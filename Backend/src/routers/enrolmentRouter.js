import express from "express";
import mongoose from "mongoose";
import PromotionRun from "../models/promotionRun.js";
import { ACTIVITY_ACTIONS } from "../models/activityLog.js";
import { isAuthentic } from "../models/tokens.js";
import { logActivity } from "../services/activityLog.js";
import {
  EnrolmentError,
  getClassHistory,
  moveStudentToClass,
} from "../services/enrolment.js";
import {
  applyPromotion,
  getPromotionPreview,
  getUndoBlocker,
  undoPromotion,
} from "../services/promotion.js";
import { admitJuniorGraduateToSenior } from "../services/studentAccounts.js";

// Admin-only: class history, moving students between classes, admitting
// Junior graduates to the Senior school, and end-of-year promotion.
const enrolmentRouter = express.Router();

enrolmentRouter.use((req, res, next) => {
  let claims;
  try {
    claims = isAuthentic(req);
  } catch {
    return res.status(401).json({ message: "A valid access token is required." });
  }
  if (claims.role !== "admin" || typeof claims.id !== "string") {
    return res
      .status(403)
      .json({ message: "Only administrators can manage student classes." });
  }
  req.adminId = claims.id;
  return next();
});

const sendError = (res, error, fallbackMessage) => {
  if (error instanceof EnrolmentError || error.statusCode) {
    return res.status(error.statusCode ?? 400).json({
      message: error.message,
      ...(error.code ? { code: error.code } : {}),
    });
  }
  if (error.code === 11000) {
    return res.status(409).json({
      message: "Someone else changed these records at the same time. Reload and try again.",
    });
  }
  if (error.name === "ValidationError" || error.name === "CastError") {
    return res.status(400).json({ message: error.message });
  }
  console.error(`${fallbackMessage}:`, error.message);
  return res.status(500).json({ message: `${fallbackMessage}.` });
};

const requireStudentId = (req, res) => {
  if (!mongoose.isValidObjectId(req.params.studentId)) {
    res.status(400).json({ message: "A valid student is required." });
    return null;
  }
  return req.params.studentId;
};

const parsePastDate = (value) => {
  if (value === undefined || value === null || value === "") return new Date();
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T12:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    return null;
  }
  return date > new Date() ? null : date;
};

enrolmentRouter.get("/students/:studentId/history", async (req, res) => {
  const studentId = requireStudentId(req, res);
  if (!studentId) return;
  try {
    return res.status(200).json(await getClassHistory(studentId));
  } catch (error) {
    return sendError(res, error, "Unable to load the class history");
  }
});

enrolmentRouter.post("/students/:studentId/move", async (req, res) => {
  const studentId = requireStudentId(req, res);
  if (!studentId) return;
  const { className, note = "", effectiveDate } = req.body ?? {};
  const date = parsePastDate(effectiveDate);
  if (typeof className !== "string" || !className.trim()) {
    return res.status(400).json({ message: "Choose the class to move the student to." });
  }
  if (typeof note !== "string" || note.length > 500) {
    return res.status(400).json({ message: "The note must be 500 characters or fewer." });
  }
  if (!date) {
    return res.status(400).json({ message: "The effective date must be today or earlier." });
  }

  try {
    const result = await moveStudentToClass(studentId, className.trim(), {
      performedBy: req.adminId,
      note: note.trim(),
      date,
    });
    const name = `${result.student.first_name} ${result.student.last_name}`;
    logActivity(req, ACTIVITY_ACTIONS.MOVE_STUDENT, {
      targetType: "student",
      targetId: result.student._id,
      studentId: result.student.student_id,
      name,
      changes: { class: { from: result.fromClass, to: result.toClass } },
      sameStream: result.sameStream,
      movedResults: result.movedResults,
    });
    return res.status(200).json({
      message: result.sameStream
        ? `${name} moved to ${result.toClass}. ${result.movedResults} result${result.movedResults === 1 ? "" : "s"} for ${result.academicYear} moved with them.`
        : `${name} moved to ${result.toClass}. Their results stay with ${result.fromClass} because ${result.isGradeChange ? "the grade changed" : "the programme is different"}.`,
      ...result,
      student: {
        _id: result.student._id,
        class: result.student.class,
        section: result.student.section,
      },
    });
  } catch (error) {
    return sendError(res, error, "Unable to move the student");
  }
});

enrolmentRouter.post("/students/:studentId/admit-senior", async (req, res) => {
  const studentId = requireStudentId(req, res);
  if (!studentId) return;
  const { className, enrollmentDate } = req.body ?? {};
  if (typeof className !== "string" || !className.trim()) {
    return res.status(400).json({ message: "Choose a Grade 10 class." });
  }
  if (
    enrollmentDate !== undefined &&
    enrollmentDate !== "" &&
    (typeof enrollmentDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(enrollmentDate))
  ) {
    return res.status(400).json({ message: "Provide a valid enrolment date." });
  }

  try {
    const { student, username, password, guardianAccess } =
      await admitJuniorGraduateToSenior(studentId, {
        className: className.trim(),
        enrollmentDate,
        performedBy: req.adminId,
      });
    logActivity(req, ACTIVITY_ACTIONS.ADMIT_SENIOR, {
      targetType: "student",
      targetId: student._id,
      studentId: student.student_id,
      name: `${student.first_name} ${student.last_name}`,
      class: student.class,
      juniorRecord: studentId,
    });
    return res.status(201).json({
      message: `${student.first_name} ${student.last_name} was admitted to ${student.class} as student ${student.student_id}.`,
      student: {
        id: student._id,
        first_name: student.first_name,
        last_name: student.last_name,
        student_id: student.student_id,
        class: student.class,
      },
      credentials: { username, password },
      guardianAccess,
    });
  } catch (error) {
    return sendError(res, error, "Unable to admit the student to the Senior school");
  }
});

enrolmentRouter.get("/promotion", async (_req, res) => {
  try {
    return res.status(200).json(await getPromotionPreview());
  } catch (error) {
    return sendError(res, error, "Unable to load the promotion list");
  }
});

enrolmentRouter.post("/promotion", async (req, res) => {
  const { decisions, confirmLate = false } = req.body ?? {};
  try {
    const { run, summary, fromLabel, toLabel } = await applyPromotion(decisions, {
      performedBy: req.adminId,
      confirmLate: confirmLate === true,
    });
    logActivity(req, ACTIVITY_ACTIONS.PROMOTE_STUDENTS, {
      title: `End-of-year promotion ${fromLabel} → ${toLabel}`,
      runId: run._id,
      ...summary,
    });
    return res.status(201).json({
      message: `Promotion from ${fromLabel} complete: ${summary.promoted} promoted, ${summary.repeating} repeating, ${summary.graduated} graduated, ${summary.left} left.`,
      runId: run._id,
      summary,
    });
  } catch (error) {
    return sendError(res, error, "Unable to promote students");
  }
});

enrolmentRouter.get("/promotion/runs", async (_req, res) => {
  try {
    const runs = await PromotionRun.find()
      .sort({ createdAt: -1 })
      .select("fromStartYear isActive status summary createdAt undoneAt")
      .lean();
    const serialized = await Promise.all(
      runs.map(async (run) => ({
        id: String(run._id),
        fromLabel: `${run.fromStartYear}/${run.fromStartYear + 1}`,
        isActive: run.isActive,
        status: run.status,
        summary: run.summary,
        createdAt: run.createdAt,
        undoneAt: run.undoneAt,
        undoBlockedReason: run.isActive ? await getUndoBlocker(run) : null,
      })),
    );
    return res.status(200).json(serialized);
  } catch (error) {
    return sendError(res, error, "Unable to load past promotions");
  }
});

enrolmentRouter.post("/promotion/runs/:runId/undo", async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.runId)) {
    return res.status(400).json({ message: "A valid promotion is required." });
  }
  try {
    const run = await undoPromotion(req.params.runId, { performedBy: req.adminId });
    const fromLabel = `${run.fromStartYear}/${run.fromStartYear + 1}`;
    logActivity(req, ACTIVITY_ACTIONS.UNDO_PROMOTION, {
      title: `End-of-year promotion from ${fromLabel} undone`,
      runId: run._id,
      students: run.decisions.length,
    });
    return res.status(200).json({
      message: `The promotion from ${fromLabel} was undone. ${run.decisions.length} students are back in their previous classes.`,
    });
  } catch (error) {
    return sendError(res, error, "Unable to undo the promotion");
  }
});

export default enrolmentRouter;
