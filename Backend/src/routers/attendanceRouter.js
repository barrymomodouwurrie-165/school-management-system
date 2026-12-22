import express from "express";
import mongoose from "mongoose";
import AttendanceSession from "../models/attendanceSession.js";
import ClassRoom from "../models/classRoom.js";
import StudentUser, {
  INACTIVE_STUDENT_STATUSES,
} from "../models/studentUser.js";
import { isAuthentic } from "../models/tokens.js";
import {
  getAcademicPeriod,
  getAcademicYearRange,
  TERMS,
} from "../utils/academicPeriod.js";
import { logActivity } from "../services/activityLog.js";
import { ACTIVITY_ACTIONS } from "../models/activityLog.js";

const attendanceRouter = express.Router();

const getTeacherClaims = (req, res) => {
  let claims;
  try {
    claims = isAuthentic(req);
  } catch {
    res.status(401).json({ message: "A valid access token is required." });
    return null;
  }

  if (claims.role !== "teacher") {
    res.status(403).json({ message: "Only teachers can access attendance." });
    return null;
  }

  return claims;
};

const getAdminClaims = (req, res) => {
  let claims;
  try {
    claims = isAuthentic(req);
  } catch {
    res.status(401).json({ message: "A valid access token is required." });
    return null;
  }

  if (claims.role !== "admin") {
    res.status(403).json({ message: "Only administrators can access attendance." });
    return null;
  }

  return claims;
};

const getStudentClaims = (req, res) => {
  let claims;
  try {
    claims = isAuthentic(req);
  } catch {
    res.status(401).json({ message: "A valid access token is required." });
    return null;
  }

  if (claims.role !== "student" || typeof claims.id !== "string") {
    res.status(403).json({ message: "Only students can view their attendance." });
    return null;
  }

  return claims;
};

const getClassDate = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value
    ? null
    : date;
};

const getTeacherClass = async (classId, teacherId) => {
  if (!mongoose.isValidObjectId(classId)) return null;
  return ClassRoom.findOne({
    _id: classId,
    class_teacher: teacherId,
    status: "Active",
  });
};

const getClassStudents = (className) =>
  StudentUser.find({ class: className, status: { $nin: INACTIVE_STUDENT_STATUSES } })
    .select("_id student_id first_name last_name gender")
    .sort({ last_name: 1, first_name: 1 })
    .lean();

const hideTransferredStudents = (session) => {
  if (!session) return session;

  return {
    ...session,
    entries: session.entries
      .filter((entry) => !INACTIVE_STUDENT_STATUSES.includes(entry.student?.status))
      .map((entry) => ({
        ...entry,
        studentGender: entry.studentGender || entry.student?.gender,
        student: entry.student?._id ?? entry.student,
      })),
  };
};

const buildAttendanceEntries = (students, entries, call) => {
  if (!Array.isArray(entries) || entries.length !== students.length) {
    return null;
  }

  const marksByStudent = new Map();
  for (const entry of entries) {
    if (
      !entry ||
      typeof entry.studentId !== "string" ||
      typeof entry[call] !== "boolean" ||
      marksByStudent.has(entry.studentId)
    ) {
      return null;
    }
    marksByStudent.set(entry.studentId, entry[call]);
  }

  if (students.some((student) => !marksByStudent.has(String(student._id)))) {
    return null;
  }

  return students.map((student) => ({
    student: student._id,
    studentId: student.student_id,
    studentName: `${student.first_name} ${student.last_name}`,
    studentGender: student.gender,
    firstCall:
      call === "firstCall"
        ? marksByStudent.get(String(student._id))
        : false,
    secondCall:
      call === "secondCall"
        ? marksByStudent.get(String(student._id))
        : false,
  }));
};

const getAttendanceLogDetails = (session, call) => ({
  sessionId: session._id,
  classId: session.classroom,
  className: session.className,
  date: session.date.toISOString().slice(0, 10),
  academicYear: session.academicYear,
  term: session.term,
  call,
});

const getPercentage = (count, total) =>
  total === 0 ? 0 : Math.round((count / total) * 1000) / 10;

const getEntryGender = (entry) =>
  (entry.studentGender || entry.student?.gender || "").toLowerCase();

const getGenderAnalysis = (entries, gender) => {
  const students = entries.filter((entry) => getEntryGender(entry) === gender);
  const present = students.filter((entry) => entry.firstCall).length;
  const late = students.filter(
    (entry) => !entry.firstCall && entry.secondCall,
  ).length;
  const absent = students.length - present - late;

  return {
    total: students.length,
    present: { count: present, percentage: getPercentage(present, students.length) },
    late: { count: late, percentage: getPercentage(late, students.length) },
    absent: { count: absent, percentage: getPercentage(absent, students.length) },
  };
};

const getAttendanceAnalysis = (entries) => ({
  totalStudents: entries.length,
  male: getGenderAnalysis(entries, "male"),
  female: getGenderAnalysis(entries, "female"),
  unclassified: entries.filter(
    (entry) => !["male", "female"].includes(getEntryGender(entry)),
  ).length,
});

const withAttendanceAnalysis = (session) => {
  const visibleSession = hideTransferredStudents(session);
  return visibleSession
    ? {
        ...visibleSession,
        analysis: getAttendanceAnalysis(visibleSession.entries),
      }
    : visibleSession;
};

attendanceRouter.get("/student/me", async (req, res) => {
  const claims = getStudentClaims(req, res);
  if (!claims) return;

  try {
    const student = await StudentUser.findById(claims.id)
      .select("_id")
      .lean();
    if (!student) {
      return res.status(404).json({ message: "Student account was not found." });
    }

    const currentPeriod = getAcademicPeriod();
    const academicYear =
      typeof req.query.academicYear === "string"
        ? req.query.academicYear
        : currentPeriod.academicYear;
    if (!/^\d{4}\/\d{2,4}$/.test(academicYear)) {
      return res.status(400).json({
        message: "Academic year must use the YYYY/YY or YYYY/YYYY format.",
      });
    }
    const term =
      typeof req.query.term === "string"
        ? req.query.term
        : currentPeriod.term || TERMS[TERMS.length - 1];
    if (!TERMS.includes(term)) {
      return res.status(400).json({ message: "A valid term is required." });
    }

    const startYear = Number(academicYear.slice(0, 4));
    const { start: yearStart, end: yearEnd } = getAcademicYearRange(startYear);

    const sessions = await AttendanceSession.find({
      date: { $gte: yearStart, $lt: yearEnd },
      "entries.student": student._id,
    })
      .sort({ date: -1 })
      .select("date entries secondCallSavedAt term")
      .lean();
    const termSessions = sessions.filter(
      (session) =>
        (session.term || getAcademicPeriod(session.date).term) === term,
    );

    let completedDays = 0;
    let attendedDays = 0;
    let absences = 0;
    const recentDays = termSessions.slice(0, 5).map((session) => {
      const entry = session.entries.find(
        (item) => String(item.student) === String(student._id),
      );
      let status;
      if (entry?.firstCall) {
        status = "Present";
      } else if (entry?.secondCall) {
        status = "Late";
      } else if (session.secondCallSavedAt) {
        status = "Absent";
      } else {
        status = "Pending";
      }

      if (session.secondCallSavedAt) {
        completedDays += 1;
        if (status === "Absent") {
          absences += 1;
        } else {
          attendedDays += 1;
        }
      }

      return {
        date: session.date,
        status,
        isComplete: Boolean(session.secondCallSavedAt),
      };
    });

    for (const session of termSessions.slice(5)) {
      const entry = session.entries.find(
        (item) => String(item.student) === String(student._id),
      );
      if (!session.secondCallSavedAt) continue;

      completedDays += 1;
      if (entry?.firstCall || entry?.secondCall) {
        attendedDays += 1;
      } else {
        absences += 1;
      }
    }

    return res.status(200).json({
      academicYear,
      term,
      overallAttendance:
        completedDays === 0
          ? 0
          : Math.round((attendedDays / completedDays) * 1000) / 10,
      classesRecorded: completedDays,
      absences,
      recentDays,
    });
  } catch (error) {
    console.error("Student attendance retrieval failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to retrieve your attendance." });
  }
});

attendanceRouter.get("/admin/sessions", async (req, res) => {
  const claims = getAdminClaims(req, res);
  if (!claims) return;

  const date =
    req.query.date === undefined
      ? getClassDate(new Date().toISOString().slice(0, 10))
      : getClassDate(req.query.date);
  if (!date) {
    return res
      .status(400)
      .json({ message: "Date must use the YYYY-MM-DD format." });
  }

  try {
    const [sessions, classrooms, activeClassrooms, dailySessions] = await Promise.all([
      AttendanceSession.find()
        .sort({ date: -1, createdAt: -1 })
        .populate("markingTeacher", "first_name last_name")
        .populate("entries.student", "gender")
        .lean(),
      ClassRoom.find().select("name").sort({ name: 1 }).lean(),
      ClassRoom.find({ status: "Active" })
        .select("name")
        .sort({ name: 1 })
        .lean(),
      AttendanceSession.find({ date })
        .select("className firstCallSavedAt secondCallSavedAt markingTeacher")
        .populate("markingTeacher", "first_name last_name")
        .lean(),
    ]);
    const dailySessionByClass = new Map(
      dailySessions.map((session) => [session.className, session]),
    );

    return res.status(200).json({
      classes: [
        ...new Set([
          ...classrooms.map((classroom) => classroom.name),
          ...sessions.map((session) => session.className),
        ]),
      ].sort(),
      dailyAttendance: {
        date: date.toISOString().slice(0, 10),
        classes: activeClassrooms.map((classroom) => {
          const session = dailySessionByClass.get(classroom.name);
          return {
            className: classroom.name,
            isMarked: Boolean(session?.firstCallSavedAt),
            isComplete: Boolean(session?.secondCallSavedAt),
            firstCallSavedAt: session?.firstCallSavedAt ?? null,
            secondCallSavedAt: session?.secondCallSavedAt ?? null,
            markingTeacher: session?.markingTeacher
              ? `${session.markingTeacher.first_name} ${session.markingTeacher.last_name}`
              : null,
          };
        }),
      },
      sessions: sessions.map((session) => ({
        ...session,
        term: session.term || getAcademicPeriod(session.date).term,
        analysis: getAttendanceAnalysis(session.entries),
      })),
    });
  } catch (error) {
    console.error("Admin attendance retrieval failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to retrieve attendance right now." });
  }
});

attendanceRouter.get("/classes", async (req, res) => {
  const claims = getTeacherClaims(req, res);
  if (!claims) return;

  try {
    const classrooms = await ClassRoom.find({
      class_teacher: claims.id,
      status: "Active",
    })
      .select("_id name")
      .sort({ name: 1 })
      .lean();

    const classesWithStudents = await Promise.all(
      classrooms.map(async (classroom) => ({
        ...classroom,
        students: await getClassStudents(classroom.name),
      })),
    );

    return res.status(200).json(classesWithStudents);
  } catch (error) {
    console.error("Attendance class retrieval failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to retrieve your classes right now." });
  }
});

attendanceRouter.get("/classes/:classId/sessions", async (req, res) => {
  const claims = getTeacherClaims(req, res);
  if (!claims) return;

  try {
    const classroom = await getTeacherClass(req.params.classId, claims.id);
    if (!classroom) {
      return res
        .status(403)
        .json({ message: "You are not the class teacher for this class." });
    }

    const query = { classroom: classroom._id };
    if (req.query.date !== undefined) {
      const date = getClassDate(req.query.date);
      if (!date) {
        return res
          .status(400)
          .json({ message: "Date must use the YYYY-MM-DD format." });
      }
      query.date = date;
      const session = await AttendanceSession.findOne(query)
        .populate("entries.student", "status gender")
        .lean();
      return res.status(200).json(withAttendanceAnalysis(session));
    }

    const sessions = await AttendanceSession.find(query)
      .sort({ date: -1 })
      .populate("entries.student", "status gender")
      .lean();
    return res.status(200).json(sessions.map(withAttendanceAnalysis));
  } catch (error) {
    console.error("Attendance retrieval failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to retrieve attendance right now." });
  }
});

attendanceRouter.post("/classes/:classId/sessions", async (req, res) => {
  const claims = getTeacherClaims(req, res);
  if (!claims) return;

  const body = req.body && typeof req.body === "object" ? req.body : {};
  if (!["first", "second"].includes(body.call)) {
    return res
      .status(400)
      .json({ message: "Call must be either first or second." });
  }

  const date = getClassDate(body.date);
  if (!date) {
    return res
      .status(400)
      .json({ message: "Date must use the YYYY-MM-DD format." });
  }
  const today = getClassDate(new Date().toISOString().slice(0, 10));
  if (date > today || date.getUTCDay() === 0 || date.getUTCDay() === 6) {
    return res.status(400).json({
      message: "Attendance can only be marked for a school day up to today.",
    });
  }

  if (
    body.academicYear !== undefined &&
    (typeof body.academicYear !== "string" ||
      !/^\d{4}\/\d{2,4}$/.test(body.academicYear.trim()))
  ) {
    return res
      .status(400)
      .json({ message: "A valid academic year is required." });
  }

  try {
    const attendancePeriod = getAcademicPeriod(date);
    const currentPeriod = getAcademicPeriod();
    if (
      !attendancePeriod.isTermOpen ||
      !currentPeriod.isTermOpen ||
      attendancePeriod.academicYear !== currentPeriod.academicYear ||
      attendancePeriod.term !== currentPeriod.term
    ) {
      return res.status(409).json({
        message: "Attendance is closed for this term.",
      });
    }

    const classroom = await getTeacherClass(req.params.classId, claims.id);
    if (!classroom) {
      return res
        .status(403)
        .json({ message: "You are not the class teacher for this class." });
    }

    const students = await getClassStudents(classroom.name);
    const callKey = body.call === "first" ? "firstCall" : "secondCall";
    const callEntries = buildAttendanceEntries(students, body.entries, callKey);
    if (!callEntries) {
      return res.status(400).json({
        message:
          "Attendance must include exactly one mark for every student in the class.",
      });
    }

    const existingSession = await AttendanceSession.findOne({
      classroom: classroom._id,
      date,
    });

    if (body.call === "first") {
      if (existingSession) {
        return res.status(409).json({
          message: "The first call has already been saved for this date.",
        });
      }

      const session = await AttendanceSession.create({
        classroom: classroom._id,
        className: classroom.name,
        date,
        academicYear: attendancePeriod.academicYear,
        term: attendancePeriod.term,
        markingTeacher: claims.id,
        entries: callEntries,
        firstCallSavedAt: new Date(),
      });
      const presentCount = callEntries.filter((entry) => entry.firstCall).length;
      logActivity(req, ACTIVITY_ACTIONS.UPDATE_ATTENDANCE, {
        ...getAttendanceLogDetails(session, "first"),
        presentCount,
        absentCount: callEntries.length - presentCount,
        changes: callEntries.map((entry) => ({
          studentId: String(entry.student),
          studentNumber: entry.studentId,
          studentName: entry.studentName,
          field: "firstCall",
          from: null,
          to: entry.firstCall,
        })),
      });
      return res.status(201).json(session);
    }

    if (!existingSession) {
      return res.status(409).json({
        message: "Save the first call before saving the second call.",
      });
    }

    if (existingSession.secondCallSavedAt) {
      return res.status(409).json({
        message: "The second call has already been saved for this date.",
      });
    }

    const existingByStudent = new Map(
      existingSession.entries.map((entry) => [String(entry.student), entry]),
    );
    if (students.some((student) => !existingByStudent.has(String(student._id)))) {
      return res.status(409).json({
        message: "The class roster changed after the first call was saved.",
      });
    }

    const secondCallChanges = [];
    for (const entry of callEntries) {
      const existingEntry = existingByStudent.get(String(entry.student));
      if (existingEntry.secondCall !== entry.secondCall) {
        secondCallChanges.push({
          studentId: String(entry.student),
          studentNumber: entry.studentId,
          studentName: entry.studentName,
          field: "secondCall",
          from: existingEntry.secondCall,
          to: entry.secondCall,
        });
      }
      existingEntry.secondCall = entry.secondCall;
    }
    existingSession.secondCallSavedAt = new Date();
    await existingSession.save();
    const presentCount = callEntries.filter((entry) => entry.secondCall).length;
    logActivity(req, ACTIVITY_ACTIONS.UPDATE_ATTENDANCE, {
      ...getAttendanceLogDetails(existingSession, "second"),
      presentCount,
      absentCount: callEntries.length - presentCount,
      changes: secondCallChanges,
    });

    return res.status(200).json(existingSession);
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({
        message: "Attendance for this class and date has already been started.",
      });
    }
    if (error.name === "ValidationError" || error.name === "CastError") {
      return res.status(400).json({ message: error.message });
    }
    console.error("Attendance save failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to save attendance right now." });
  }
});

export default attendanceRouter;
