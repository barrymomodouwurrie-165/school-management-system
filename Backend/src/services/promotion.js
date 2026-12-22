// End-of-year promotion: every current student is promoted, repeats,
// graduates (Grade 9 from the Junior school, Grade 12 from the Senior
// school) or leaves.
import AttendanceSession from "../models/attendanceSession.js";
import ClassEnrolment from "../models/classEnrolment.js";
import ClassRoom from "../models/classRoom.js";
import PromotionRun from "../models/promotionRun.js";
import StudentResult from "../models/studentResult.js";
import StudentUser from "../models/studentUser.js";
import {
  getAcademicPeriod,
  getDefaultTermDates,
  getSavedAcademicYears,
} from "../utils/academicPeriod.js";
import {
  changeEnrolment,
  EnrolmentError,
  ensureCurrentEnrolment,
  markStudentLeft,
} from "./enrolment.js";

const CURRENT_STATUSES = ["Active", "Suspended"];
const GRADUATING_GRADES = [9, 12];

const yearLabel = (startYear) => `${startYear}/${startYear + 1}`;

const getThirdTermEnd = (startYear) => {
  const saved = getSavedAcademicYears().find((year) => year.startYear === startYear);
  if (saved) return saved.terms[2].endDate;
  return new Date(`${getDefaultTermDates(startYear)[2].endDate}T00:00:00.000Z`);
};

/**
 * The academic year to promote from: the most recent year whose Third Term
 * has ended. isLate is true when the next year's First Term has already
 * started.
 */
export const getPromotionYear = (date = new Date()) => {
  const period = getAcademicPeriod(date);
  const startYear = Number(period.academicYear.slice(0, 4));
  const yearHasEnded =
    (period.term === null && period.periodLabel !== "Before First Term") ||
    (period.term === "Third Term" && !period.isTermOpen);
  const fromStartYear = yearHasEnded ? startYear : startYear - 1;
  return {
    fromStartYear,
    fromLabel: yearLabel(fromStartYear),
    toLabel: yearLabel(fromStartYear + 1),
    isLate: !yearHasEnded && period.periodLabel !== "Before First Term",
    yearEndedOn: getThirdTermEnd(fromStartYear).toISOString().slice(0, 10),
  };
};

const getAllowedOutcomes = (grade) =>
  GRADUATING_GRADES.includes(grade)
    ? ["graduate", "repeat", "leave"]
    : ["promote", "repeat", "leave"];

const studentName = (student) => `${student.first_name} ${student.last_name}`;

/**
 * Students to promote, grouped by class, with the suggested outcome:
 * promote to the same stream in the next grade, or graduate from Grade 9
 * and Grade 12. Students admitted after the year ended are left out: they
 * were admitted for the new year.
 */
export const getPromotionPreview = async () => {
  const year = getPromotionYear();
  const activeRun = await PromotionRun.findOne({
    fromStartYear: year.fromStartYear,
    isActive: true,
  })
    .select("createdAt summary status")
    .lean();

  const [students, classrooms] = await Promise.all([
    StudentUser.find({ status: { $in: CURRENT_STATUSES } })
      .sort({ class: 1, last_name: 1, first_name: 1 })
      .lean(),
    ClassRoom.find({ status: "Active" })
      .select("name grade section program stream_number")
      .sort({ grade: 1, name: 1 })
      .lean(),
  ]);
  const classroomByName = new Map(classrooms.map((item) => [item.name, item]));
  const yearEnd = new Date(`${year.yearEndedOn}T23:59:59.999Z`);

  const classes = new Map();
  const admittedForNewYear = [];
  for (const student of students) {
    const enrolment = await ensureCurrentEnrolment(student);
    if (enrolment.startDate > yearEnd) {
      admittedForNewYear.push({
        id: String(student._id),
        name: studentName(student),
        studentId: student.student_id,
        className: student.class,
      });
      continue;
    }

    const classroom = classroomByName.get(student.class) ?? null;
    if (!classes.has(student.class)) {
      const grade = classroom?.grade ?? null;
      const nextGradeOptions = classrooms
        .filter(
          (item) => item.grade === grade + 1 && item.section === classroom?.section,
        )
        .map((item) => item.name);
      const sameGradeOptions = classrooms
        .filter((item) => item.grade === grade && item.section === classroom?.section)
        .map((item) => item.name);
      const defaultTarget =
        classrooms.find(
          (item) =>
            item.grade === grade + 1 &&
            item.section === classroom?.section &&
            item.program === classroom?.program &&
            (item.stream_number ?? null) === (classroom?.stream_number ?? null),
        )?.name ?? null;
      classes.set(student.class, {
        className: student.class,
        grade,
        section: classroom?.section ?? student.section,
        isActiveClass: Boolean(classroom),
        allowedOutcomes: grade ? getAllowedOutcomes(grade) : ["repeat", "leave"],
        promoteOptions: GRADUATING_GRADES.includes(grade) ? [] : nextGradeOptions,
        repeatOptions: sameGradeOptions.length ? sameGradeOptions : [student.class],
        defaultPromoteTarget: GRADUATING_GRADES.includes(grade) ? null : defaultTarget,
        students: [],
      });
    }
    const group = classes.get(student.class);
    const suggestedOutcome = !group.grade
      ? "repeat"
      : GRADUATING_GRADES.includes(group.grade)
        ? "graduate"
        : "promote";
    group.students.push({
      id: String(student._id),
      name: studentName(student),
      studentId: student.student_id,
      status: student.status,
      outcome: suggestedOutcome,
      toClass:
        suggestedOutcome === "promote"
          ? group.defaultPromoteTarget
          : suggestedOutcome === "repeat"
            ? student.class
            : null,
    });
  }

  return {
    ...year,
    activeRun: activeRun
      ? {
          id: String(activeRun._id),
          createdAt: activeRun.createdAt,
          summary: activeRun.summary,
          status: activeRun.status,
        }
      : null,
    classes: [...classes.values()].sort(
      (first, second) =>
        (first.grade ?? 99) - (second.grade ?? 99) ||
        first.className.localeCompare(second.className),
    ),
    admittedForNewYear,
  };
};

/**
 * Applies the admin's decisions: [{ studentId, outcome, toClass }]. Every
 * student in the preview needs exactly one decision.
 */
export const applyPromotion = async (
  decisions,
  { performedBy, confirmLate = false },
) => {
  const preview = await getPromotionPreview();
  if (preview.activeRun) {
    throw new EnrolmentError(
      `Students have already been promoted from ${preview.fromLabel}. Undo that promotion first to run it again.`,
      409,
    );
  }
  if (preview.isLate && !confirmLate) {
    const error = new EnrolmentError(
      `The ${preview.toLabel} school year has already started. Confirm to promote students from ${preview.fromLabel} anyway.`,
      409,
    );
    error.code = "PROMOTION_LATE";
    throw error;
  }
  if (!Array.isArray(decisions)) {
    throw new EnrolmentError("Provide a decision for every student.");
  }

  const expected = new Map();
  for (const group of preview.classes) {
    for (const student of group.students) expected.set(student.id, group);
  }
  const decisionById = new Map();
  for (const decision of decisions) {
    const group = expected.get(decision?.studentId);
    if (!group || decisionById.has(decision.studentId)) {
      throw new EnrolmentError("Each decision must be for a different student in the list.");
    }
    if (!group.allowedOutcomes.includes(decision.outcome)) {
      throw new EnrolmentError(
        `Students in ${group.className} can only ${group.allowedOutcomes.join(", ")}.`,
      );
    }
    if (decision.outcome === "promote" && !group.promoteOptions.includes(decision.toClass)) {
      throw new EnrolmentError(
        `Choose a Grade ${group.grade + 1} class for each student promoted from ${group.className}.`,
      );
    }
    if (decision.outcome === "repeat" && !group.repeatOptions.includes(decision.toClass)) {
      throw new EnrolmentError(
        `Choose a Grade ${group.grade ?? ""} class for each student repeating ${group.className}.`,
      );
    }
    decisionById.set(decision.studentId, decision);
  }
  if (decisionById.size !== expected.size) {
    throw new EnrolmentError(
      `Provide a decision for all ${expected.size} students (${expected.size - decisionById.size} missing). The list may have changed; reload and try again.`,
    );
  }

  const students = await StudentUser.find({ _id: { $in: [...expected.keys()] } });
  const summary = { promoted: 0, repeating: 0, graduated: 0, left: 0 };
  const run = await PromotionRun.create({
    fromStartYear: preview.fromStartYear,
    createdBy: performedBy,
    decisions: students.map((student) => {
      const decision = decisionById.get(String(student._id));
      return {
        student: student._id,
        studentNumber: student.student_id,
        studentName: studentName(student),
        outcome: decision.outcome,
        fromClass: student.class,
        toClass: ["promote", "repeat"].includes(decision.outcome) ? decision.toClass : null,
        previous: {
          class: student.class,
          section: student.section,
          status: student.status,
          leftAt: student.leftAt ?? null,
          accessExpiresAt: student.accessExpiresAt ?? null,
        },
      };
    }),
  });

  const now = new Date();
  for (const student of students) {
    const decision = decisionById.get(String(student._id));
    if (decision.outcome === "promote" || decision.outcome === "repeat") {
      await changeEnrolment(student, decision.toClass, {
        startReason: decision.outcome === "promote" ? "promotion" : "repeat",
        date: now,
        academicYear: preview.toLabel,
        performedBy,
        runId: run._id,
      });
      student.class = decision.toClass;
      summary[decision.outcome === "promote" ? "promoted" : "repeating"] += 1;
    } else {
      await markStudentLeft(student, decision.outcome === "graduate" ? "Graduated" : "Transferred", {
        performedBy,
        date: now,
        runId: run._id,
      });
      summary[decision.outcome === "graduate" ? "graduated" : "left"] += 1;
    }
    await student.save();
  }

  run.summary = summary;
  run.status = "completed";
  await run.save();
  return { run, summary, fromLabel: preview.fromLabel, toLabel: preview.toLabel };
};

/**
 * Whether a run can still be undone: nothing has been recorded for the new
 * year since it ran.
 */
export const getUndoBlocker = async (run) => {
  const [attendance, results] = await Promise.all([
    AttendanceSession.exists({ createdAt: { $gt: run.createdAt } }),
    StudentResult.exists({ createdAt: { $gt: run.createdAt } }),
  ]);
  if (attendance) return "Attendance has been marked since the promotion.";
  if (results) return "Marks have been entered since the promotion.";
  return null;
};

export const undoPromotion = async (runId, { performedBy }) => {
  const run = await PromotionRun.findOne({ _id: runId, isActive: true });
  if (!run) throw new EnrolmentError("That promotion was not found or was already undone.", 404);
  const blocker = await getUndoBlocker(run);
  if (blocker) throw new EnrolmentError(`${blocker} It can no longer be undone.`, 409);

  for (const decision of run.decisions) {
    await StudentUser.updateOne(
      { _id: decision.student },
      {
        $set: {
          class: decision.previous.class,
          section: decision.previous.section,
          status: decision.previous.status,
          leftAt: decision.previous.leftAt,
          accessExpiresAt: decision.previous.accessExpiresAt,
        },
      },
    );
  }
  await ClassEnrolment.deleteMany({ openedByRun: run._id });
  await ClassEnrolment.updateMany(
    { closedByRun: run._id },
    {
      $set: { isCurrent: true, endDate: null, endReason: null, closedByRun: null },
    },
  );

  run.isActive = false;
  run.undoneAt = new Date();
  run.undoneBy = performedBy;
  await run.save();
  return run;
};
