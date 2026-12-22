import express from "express";
import mongoose from "mongoose";
import ClassRoom from "../models/classRoom.js";
import Exam from "../models/exam.js";
import StaffUser from "../models/staffUser.js";
import StudentUser, {
  INACTIVE_STUDENT_STATUSES,
} from "../models/studentUser.js";
import StudentResult from "../models/studentResult.js";
import StudentResultRemark from "../models/studentResultRemark.js";
import StudentSuccessFollowUp from "../models/studentSuccessFollowUp.js";
import AttendanceSession from "../models/attendanceSession.js";
import { createStudyCoachReply, StudyCoachError } from "../services/studyCoach.js";
import ResultEntryWindow from "../models/resultEntryWindow.js";
import {
  describeGrades,
  publishResultEntryAnnouncement,
} from "../services/resultEntryNotifications.js";
import Subject from "../models/subject.js";
import { isSubjectAvailableForClass } from "../data/subjectCatalog.js";
import { isAuthentic } from "../models/tokens.js";
import {
  getAcademicPeriod,
  getAcademicYearRange,
  TERMS,
} from "../utils/academicPeriod.js";
import { logActivity } from "../services/activityLog.js";
import { ACTIVITY_ACTIONS } from "../models/activityLog.js";

const academicsRouter = express.Router();

const parseDateOnly = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value
    ? null
    : date;
};

const serializeExam = (exam) => ({
  ...exam,
  status: new Date(exam.endDate).toISOString().slice(0, 10) <
  new Date().toISOString().slice(0, 10)
    ? "Completed"
    : "Scheduled",
});

const getAdminClaims = (req, res) => {
  let claims;
  try {
    claims = isAuthentic(req);
  } catch {
    res.status(401).json({ message: "A valid access token is required." });
    return null;
  }

  if (claims.role !== "admin") {
    res.status(403).json({ message: "Only administrators can manage academics." });
    return null;
  }

  return claims;
};

const getTeacherClaims = (req, res) => {
  let claims;
  try {
    claims = isAuthentic(req);
  } catch {
    res.status(401).json({ message: "A valid access token is required." });
    return null;
  }

  if (claims.role !== "teacher" || typeof claims.id !== "string") {
    res.status(403).json({ message: "Only teachers can access these records." });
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
    res.status(403).json({ message: "Only students can access these records." });
    return null;
  }

  return claims;
};

const getTeacherClassContext = async (teacherId, className) => {
  const [staff, classroom] = await Promise.all([
    StaffUser.findById(teacherId)
      .select(
        "assigned_classes assigned_subjects subject_taught class_subject_assignments",
      )
      .lean(),
    ClassRoom.findOne({ name: className, status: "Active" }).lean(),
  ]);
  if (!staff || !classroom || !staff.assigned_classes?.includes(className)) {
    return null;
  }

  const assignedSubjects =
    staff.class_subject_assignments?.find(
      (assignment) => assignment.className === className,
    )?.subjects ??
    (staff.assigned_subjects?.length > 0
      ? staff.assigned_subjects
      : staff.subject_taught
        ? [staff.subject_taught]
        : []);
  const catalogSubjects = await Subject.find({
    name: { $in: assignedSubjects },
    section: classroom.section,
    isActive: true,
  }).lean();
  const allowedSubjects = catalogSubjects
    .filter((subject) => isSubjectAvailableForClass(subject, classroom))
    .map((subject) => subject.name);

  return { staff, classroom, allowedSubjects };
};

const getResultGrade = (total) => {
  if (total >= 80) return "A";
  if (total >= 70) return "B";
  if (total >= 60) return "C";
  if (total >= 50) return "D";
  if (total >= 40) return "E";
  return "F";
};

const isAcademicYear = (value) => {
  if (typeof value !== "string" || !/^\d{4}\/\d{4}$/.test(value)) {
    return false;
  }
  const [start, end] = value.split("/").map(Number);
  return end === start + 1;
};

const isEvaluationPeriod = (value) =>
  TERMS.includes(value);

const getCurrentAcademicYear = (date = new Date()) => {
  const startYear = Number(getAcademicPeriod(date).academicYear.slice(0, 4));
  return `${startYear}/${startYear + 1}`;
};

const isValidResultWindowSelection = (academicYear, evaluationPeriod) =>
  isAcademicYear(academicYear) && isEvaluationPeriod(evaluationPeriod);

const SCHOOL_GRADES = [7, 8, 9, 10, 11, 12];

// grades is [] when marks entry covers every grade.
const serializeResultEntryWindow = (window) => {
  const isPastDeadline =
    window?.deadlineAt && new Date(window.deadlineAt).getTime() <= Date.now();
  return {
    isOpen: Boolean(window?.isOpen && !isPastDeadline),
    deadlineAt: window?.deadlineAt ?? null,
    grades: [...(window?.grades ?? [])].sort((first, second) => first - second),
  };
};

const isGradeInEntryWindow = (entryAccess, grade) =>
  entryAccess.grades.length === 0 || entryAccess.grades.includes(grade);

const JUNIOR_CORE_SUBJECTS = [
  "English Language",
  "Mathematics",
  "General Science",
  "Social and Environmental Studies",
  "French",
];

const getAcademicYearLabel = (shortLabel) => {
  const startYear = Number(shortLabel.slice(0, 4));
  return `${startYear}/${startYear + 1}`;
};

const getPreviousAcademicPeriod = (academicYear, evaluationPeriod) => {
  const termIndex = TERMS.indexOf(evaluationPeriod);
  if (termIndex > 0) {
    return { academicYear, evaluationPeriod: TERMS[termIndex - 1] };
  }

  const startYear = Number(academicYear.slice(0, 4)) - 1;
  return {
    academicYear: `${startYear}/${startYear + 1}`,
    evaluationPeriod: TERMS[TERMS.length - 1],
  };
};

const getAverage = (records) =>
  records.length
    ? Number(
        (records.reduce((sum, record) => sum + record.total, 0) / records.length)
          .toFixed(1),
      )
    : null;

const followUpActions = [
  "student-meeting",
  "guardian-contact",
  "academic-support",
  "attendance-check-in",
  "other",
];
const studyCoachRequests = new Map();
const STUDY_COACH_REQUEST_LIMIT = 10;
const STUDY_COACH_WINDOW_MS = 60_000;

const isStudyCoachRateLimited = (studentId) => {
  const now = Date.now();
  if (studyCoachRequests.size > 5000) {
    for (const [id, timestamps] of studyCoachRequests) {
      if (timestamps.every((timestamp) => now - timestamp >= STUDY_COACH_WINDOW_MS)) {
        studyCoachRequests.delete(id);
      }
    }
  }
  const timestamps = (studyCoachRequests.get(studentId) ?? []).filter(
    (timestamp) => now - timestamp < STUDY_COACH_WINDOW_MS,
  );
  if (timestamps.length >= STUDY_COACH_REQUEST_LIMIT) {
    studyCoachRequests.set(studentId, timestamps);
    return true;
  }
  timestamps.push(now);
  studyCoachRequests.set(studentId, timestamps);
  return false;
};

const getStudentStudyContext = async (studentId) => {
  const student = await StudentUser.findById(studentId)
    .select("class status")
    .lean();
  if (!student || INACTIVE_STUDENT_STATUSES.includes(student.status)) return null;

  const classroom = await ClassRoom.findOne({ name: student.class })
    .select("name section grade program stream_number")
    .lean();
  if (!classroom) return null;

  const subjects = await Subject.find({
    section: classroom.section,
    isActive: true,
  })
    .sort({ name: 1 })
    .lean();
  const currentPeriod = getAcademicPeriod();

  return {
    className: classroom.name,
    gradeLevel: `${classroom.section} school, Grade ${classroom.grade}`,
    term: currentPeriod.term || "School break",
    academicYear: getAcademicYearLabel(currentPeriod.academicYear),
    subjects: subjects
      .filter((subject) => isSubjectAvailableForClass(subject, classroom))
      .map((subject) => ({ id: String(subject._id), name: subject.name })),
  };
};

const getJuniorGrade = (total) => {
  if (total >= 80) return { grade: "A1", aggregate: 1, remark: "Excellent" };
  if (total >= 70) return { grade: "B2", aggregate: 2, remark: "Very Good" };
  if (total >= 65) return { grade: "B3", aggregate: 3, remark: "Good" };
  if (total >= 60) return { grade: "C4", aggregate: 4, remark: "Credit" };
  if (total >= 55) return { grade: "C5", aggregate: 5, remark: "Credit" };
  if (total >= 50) return { grade: "C6", aggregate: 6, remark: "Credit" };
  if (total >= 45) return { grade: "D7", aggregate: 7, remark: "Pass" };
  if (total >= 40) return { grade: "E8", aggregate: 8, remark: "Pass" };
  return { grade: "F9", aggregate: 9, remark: "Fail" };
};

const calculateJuniorAggregate = (records) => {
  const recordsBySubject = new Map(
    records.map((record) => [record.subject, record]),
  );
  const missingCoreSubjects = JUNIOR_CORE_SUBJECTS.filter(
    (subject) => !recordsBySubject.has(subject),
  );
  const coreResults = JUNIOR_CORE_SUBJECTS.map(
    (subject) =>
      recordsBySubject.get(subject) ?? {
        subject,
        total: 0,
        testScore: null,
        examScore: null,
        isMissing: true,
      },
  );
  const otherSubjects = records.filter(
    (record) => !JUNIOR_CORE_SUBJECTS.includes(record.subject),
  );
  if (otherSubjects.length < 1) {
    return {
      aggregate: null,
      selectedSubjects: coreResults.map((record) => record.subject),
      missingCoreSubjects,
      defaultedCoreSubjects: missingCoreSubjects,
      additionalSubjectsNeeded: Math.max(0, 1 - otherSubjects.length),
    };
  }

  const bestAdditionalResults = [...otherSubjects]
    .sort(
      (first, second) =>
        getJuniorGrade(first.total).aggregate -
        getJuniorGrade(second.total).aggregate,
    )
    .slice(0, 1);
  const selectedRecords = [...coreResults, ...bestAdditionalResults];

  return {
    aggregate: selectedRecords.reduce(
      (sum, record) => sum + getJuniorGrade(record.total).aggregate,
      0,
    ),
    selectedSubjects: selectedRecords.map((record) => record.subject),
    missingCoreSubjects,
    defaultedCoreSubjects: missingCoreSubjects,
    additionalSubjectsNeeded: 0,
  };
};

academicsRouter.get("/student/study-coach/context", async (req, res) => {
  const claims = getStudentClaims(req, res);
  if (!claims) return;

  try {
    const context = await getStudentStudyContext(claims.id);
    if (!context) {
      return res.status(404).json({
        message: "Your active class and subjects could not be found.",
      });
    }

    return res.status(200).json({
      ...context,
      isConfigured: Boolean(process.env.OPENAI_API_KEY),
    });
  } catch (error) {
    console.error("Student study coach context retrieval failed:", error.message);
    return res.status(500).json({
      message: "Unable to load your study coach subjects.",
    });
  }
});

academicsRouter.post("/student/study-coach/chat", async (req, res) => {
  const claims = getStudentClaims(req, res);
  if (!claims) return;

  const { subject, message, mode = "chat", history = [] } = req.body ?? {};
  if (
    typeof subject !== "string" ||
    !subject.trim() ||
    subject.length > 100 ||
    typeof message !== "string" ||
    !message.trim() ||
    message.length > 2000 ||
    !["chat", "quiz"].includes(mode) ||
    !Array.isArray(history) ||
    history.length > 40
  ) {
    return res.status(400).json({
      message: "Provide a subject, a message, and a valid coach mode.",
    });
  }

  if (isStudyCoachRateLimited(claims.id)) {
    return res.status(429).json({
      message: "You have sent several requests. Please wait a minute and try again.",
    });
  }

  try {
    const context = await getStudentStudyContext(claims.id);
    if (!context) {
      return res.status(404).json({
        message: "Your active class and subjects could not be found.",
      });
    }
    if (!context.subjects.some((item) => item.name === subject.trim())) {
      return res.status(400).json({
        message: "Choose one of the subjects assigned to your class.",
      });
    }

    const reply = await createStudyCoachReply({
      subject: subject.trim(),
      gradeLevel: context.gradeLevel,
      term: `${context.term}, ${context.academicYear}`,
      mode,
      message: message.trim(),
      history,
    });
    return res.status(200).json({ reply });
  } catch (error) {
    if (error instanceof StudyCoachError) {
      return res.status(error.statusCode).json({ message: error.message });
    }
    console.error("Student study coach request failed:", error.message);
    return res.status(500).json({
      message: "Unable to get a response from the study coach.",
    });
  }
});

academicsRouter.get("/results/student/options", async (req, res) => {
  const claims = getStudentClaims(req, res);
  if (!claims) return;

  try {
    const student = await StudentUser.findById(claims.id)
      .select("class")
      .lean();
    if (!student) {
      return res.status(404).json({ message: "Student account was not found." });
    }

    const [academicYears, classes, terms] = await Promise.all([
      StudentResult.distinct("academicYear", { student: student._id }),
      StudentResult.distinct("className", { student: student._id }),
      StudentResult.distinct("evaluationPeriod", { student: student._id }),
    ]);

    return res.status(200).json({
      academicYears: academicYears.sort((first, second) =>
        second.localeCompare(first),
      ),
      classes: [...new Set([...classes, student.class])]
        .filter((className) => typeof className === "string" && className.trim())
        .sort(),
      terms: ["First Term", "Second Term", "Third Term"].filter((term) =>
        terms.includes(term),
      ),
    });
  } catch (error) {
    console.error("Student result options retrieval failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to retrieve result selections." });
  }
});

academicsRouter.get("/results/student/summary", async (req, res) => {
  const claims = getStudentClaims(req, res);
  if (!claims) return;

  try {
    const student = await StudentUser.findById(claims.id)
      .select("_id section")
      .lean();
    if (!student) {
      return res.status(404).json({ message: "Student account was not found." });
    }

    const records = await StudentResult.find({
      student: student._id,
      published: true,
    })
      .select("grade subject total academicYear evaluationPeriod")
      .lean();
    if (student.section === "Junior") {
      const latestYear = records
        .map((record) => record.academicYear)
        .sort((first, second) => second.localeCompare(first))[0];
      const termOrder = ["First Term", "Second Term", "Third Term"];
      const latestTerm = latestYear
        ? termOrder
            .filter((term) =>
              records.some(
                (record) =>
                  record.academicYear === latestYear &&
                  record.evaluationPeriod === term,
              ),
            )
            .at(-1)
        : null;
      const latestRecords = records.filter(
        (record) =>
          record.academicYear === latestYear &&
          record.evaluationPeriod === latestTerm,
      );
      return res.status(200).json({
        section: student.section,
        metric: "aggregate",
        aggregate: calculateJuniorAggregate(latestRecords),
        academicYear: latestYear ?? null,
        evaluationPeriod: latestTerm,
      });
    }

    const gradePoints = { A: 5, B: 4, C: 3, D: 2, E: 1, F: 0 };
    const cgpa =
      records.length === 0
        ? 0
        : records.reduce((sum, record) => sum + gradePoints[record.grade], 0) /
          records.length;

    return res.status(200).json({
      section: student.section,
      metric: "cgpa",
      cgpa: Number(cgpa.toFixed(2)),
      publishedSubjectCount: records.length,
    });
  } catch (error) {
    console.error("Student academic summary retrieval failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to retrieve your academic summary." });
  }
});

academicsRouter.get("/results/student", async (req, res) => {
  const claims = getStudentClaims(req, res);
  if (!claims) return;

  const { academicYear, className, evaluationPeriod } = req.query;
  if (
    !isAcademicYear(academicYear) ||
    typeof className !== "string" ||
    !className.trim() ||
    className.length > 100 ||
    !isEvaluationPeriod(evaluationPeriod)
  ) {
    return res.status(400).json({
      message: "Provide a valid academic year, class, and evaluation period.",
    });
  }

  try {
    const student = await StudentUser.findById(claims.id)
      .select("student_id first_name last_name section")
      .lean();
    if (!student) {
      return res.status(404).json({ message: "Student account was not found." });
    }

    const records = await StudentResult.find({
      student: student._id,
      academicYear,
      className: className.trim(),
      evaluationPeriod,
      published: true,
    })
      .select("subject testScore examScore total grade publishedAt publishedBy")
      .populate("publishedBy", "fullName username")
      .sort({ subject: 1 })
      .lean();
    const [classroom, savedTeacherRemark] = await Promise.all([
      ClassRoom.findOne({
        name: className.trim(),
      })
        .select("section")
        .lean(),
      StudentResultRemark.findOne({
        student: student._id,
        className: className.trim(),
        academicYear,
        evaluationPeriod,
      })
        .select("remark")
        .lean(),
    ]);
    const resultSection = classroom?.section ?? student.section;
    const teacherRemark = savedTeacherRemark?.remark?.trim() || "";

    const totalMarks = records.reduce((sum, record) => sum + record.total, 0);
    const averageMarks =
      records.length === 0 ? 0 : totalMarks / records.length;
    const averageRemark =
      averageMarks >= 80
        ? "Excellent"
        : averageMarks >= 70
          ? "Very Good"
          : averageMarks >= 60
            ? "Good"
            : averageMarks >= 40
              ? "Pass"
              : "Fail";
    const publishingAdmin = [...records]
      .sort(
        (first, second) =>
          new Date(second.publishedAt ?? 0) - new Date(first.publishedAt ?? 0),
      )
      .find((record) => record.publishedBy)?.publishedBy;

    if (resultSection === "Junior") {
      const aggregate = calculateJuniorAggregate(records);
      const missingCoreSubjects = JUNIOR_CORE_SUBJECTS.filter(
        (subject) => !records.some((record) => record.subject === subject),
      );
      const displayRecords = [
        ...records,
        ...missingCoreSubjects.map((subject) => ({
          subject,
          testScore: null,
          examScore: null,
          total: 0,
          isMissing: true,
        })),
      ].sort((first, second) => first.subject.localeCompare(second.subject));
      const subjectCounts = displayRecords.reduce(
        (counts, record) => {
          const { aggregate: subjectAggregate } = getJuniorGrade(record.total);
          if (subjectAggregate <= 6) {
            counts.credits += 1;
          } else if (subjectAggregate <= 8) {
            counts.passed += 1;
          } else {
            counts.failed += 1;
          }
          return counts;
        },
        { credits: 0, passed: 0, failed: 0 },
      );

      return res.status(200).json({
        student: {
          fullName: `${student.first_name} ${student.last_name}`,
          studentId: student.student_id,
        },
        publishingAdminName:
          publishingAdmin?.fullName?.trim() ||
          publishingAdmin?.username ||
          "Admin name unavailable",
        className: className.trim(),
        section: resultSection,
        academicYear,
        evaluationPeriod,
        subjects: displayRecords.map((record) => {
          const juniorGrade = getJuniorGrade(record.total);
          return {
            name: record.subject,
            testScore: record.isMissing ? "-" : record.testScore,
            examScore: record.isMissing ? "-" : record.examScore,
            total: record.isMissing ? "-" : record.total,
            grade: juniorGrade.grade,
            aggregateScore: juniorGrade.aggregate,
            remark: juniorGrade.remark,
            isMissing: Boolean(record.isMissing),
          };
        }),
        averageMarks: Number(averageMarks.toFixed(2)),
        averageRemark,
        teacherRemark,
        subjectCounts,
        aggregate,
      });
    }

    const gradePoints = { A: 5, B: 4, C: 3, D: 2, E: 1, F: 0 };
    const remarks = {
      A: "Excellent",
      B: "Very good",
      C: "Good",
      D: "Satisfactory",
      E: "Pass",
      F: "Needs improvement",
    };
    const gpa =
      records.length === 0
        ? 0
        : records.reduce(
            (sum, record) => sum + gradePoints[record.grade],
            0,
          ) / records.length;
    const cumulativeRecords = await StudentResult.find({
      student: student._id,
      published: true,
    })
      .select("grade")
      .lean();
    const cgpa =
      cumulativeRecords.length === 0
        ? 0
        : cumulativeRecords.reduce(
            (sum, record) => sum + gradePoints[record.grade],
            0,
          ) / cumulativeRecords.length;
    const subjectCounts = records.reduce(
      (counts, record) => {
        if (["A", "B", "C", "D"].includes(record.grade)) {
          counts.credits += 1;
        } else if (record.grade === "E") {
          counts.passed += 1;
        } else if (record.grade === "F") {
          counts.failed += 1;
        }
        return counts;
      },
      { credits: 0, passed: 0, failed: 0 },
    );
    return res.status(200).json({
      student: {
        fullName: `${student.first_name} ${student.last_name}`,
        studentId: student.student_id,
      },
      publishingAdminName:
        publishingAdmin?.fullName?.trim() ||
        publishingAdmin?.username ||
        "Admin name unavailable",
      className: className.trim(),
      section: resultSection,
      academicYear,
      evaluationPeriod,
      subjects: records.map((record) => {
        return {
          name: record.subject,
          testScore: record.testScore,
          examScore: record.examScore,
          total: record.total,
          grade: record.grade,
          gradePoint: gradePoints[record.grade],
          remark: remarks[record.grade],
        };
      }),
      averageMarks: Number(averageMarks.toFixed(2)),
      averageRemark,
      teacherRemark,
      subjectCounts,
      gpa: Number(gpa.toFixed(2)),
      cgpa: Number(cgpa.toFixed(2)),
    });
  } catch (error) {
    console.error("Student result retrieval failed:", error.message);
    return res.status(500).json({ message: "Unable to retrieve your result." });
  }
});

academicsRouter.get("/results/admin/options", async (req, res) => {
  if (!getAdminClaims(req, res)) return;

  try {
    const [academicYears, storedClasses, classrooms] = await Promise.all([
      StudentResult.distinct("academicYear"),
      StudentResult.distinct("className"),
      ClassRoom.find().select("name").sort({ name: 1 }).lean(),
    ]);

    return res.status(200).json({
      academicYears: [
        ...new Set([...academicYears, getCurrentAcademicYear()]),
      ].sort((first, second) => second.localeCompare(first)),
      classes: [...new Set([...storedClasses, ...classrooms.map((item) => item.name)])].sort(),
      terms: ["First Term", "Second Term", "Third Term"],
    });
  } catch (error) {
    console.error("Admin result options retrieval failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to retrieve result selections." });
  }
});

academicsRouter.get("/results/entry-window", async (req, res) => {
  let claims;
  try {
    claims = isAuthentic(req);
  } catch {
    return res.status(401).json({ message: "A valid access token is required." });
  }
  if (!["admin", "teacher"].includes(claims.role)) {
    return res.status(403).json({
      message: "Only administrators and teachers can view marks-entry access.",
    });
  }

  const { academicYear, evaluationPeriod } = req.query;
  if (!isValidResultWindowSelection(academicYear, evaluationPeriod)) {
    return res.status(400).json({
      message: "Provide a valid academic year and evaluation period.",
    });
  }

  try {
    const window = await ResultEntryWindow.findOne({
      academicYear,
      evaluationPeriod,
    })
      .select("isOpen deadlineAt grades")
      .lean();
    return res.status(200).json(serializeResultEntryWindow(window));
  } catch (error) {
    console.error("Result entry window retrieval failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to retrieve marks-entry access." });
  }
});

academicsRouter.put("/results/entry-window", async (req, res) => {
  const claims = getAdminClaims(req, res);
  if (!claims) return;

  const { academicYear, evaluationPeriod, isOpen, deadlineAt } = req.body ?? {};
  if (
    !isValidResultWindowSelection(academicYear, evaluationPeriod) ||
    typeof isOpen !== "boolean"
  ) {
    return res.status(400).json({
      message: "Provide a valid academic year, term, and access status.",
    });
  }

  // Omitted or empty grades mean every grade.
  const requestedGrades = req.body?.grades ?? [];
  if (
    !Array.isArray(requestedGrades) ||
    requestedGrades.some((grade) => !SCHOOL_GRADES.includes(grade))
  ) {
    return res.status(400).json({
      message: "Choose grades between Grade 7 and Grade 12.",
    });
  }
  const grades = [...new Set(requestedGrades)].sort(
    (first, second) => first - second,
  );

  let parsedDeadline = null;
  if (deadlineAt !== undefined && deadlineAt !== null && deadlineAt !== "") {
    parsedDeadline = new Date(deadlineAt);
    if (Number.isNaN(parsedDeadline.getTime())) {
      return res.status(400).json({ message: "Provide a valid deadline." });
    }
  }
  if (isOpen && (!parsedDeadline || parsedDeadline.getTime() <= Date.now())) {
    return res.status(400).json({
      message: "Set a future deadline before opening marks entry.",
    });
  }

  try {
    const update = { isOpen, updatedBy: claims.id };
    if (isOpen) update.grades = grades;
    if (parsedDeadline || deadlineAt === null || deadlineAt === "") {
      update.deadlineAt = parsedDeadline;
    }
    if (isOpen) update.deadlineAnnouncementSentAt = null;
    const previousWindow = await ResultEntryWindow.findOne({
      academicYear,
      evaluationPeriod,
    })
      .select("isOpen deadlineAt grades")
      .lean();
    const window = await ResultEntryWindow.findOneAndUpdate(
      { academicYear, evaluationPeriod },
      { $set: update },
      { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true },
    )
      .select("isOpen deadlineAt grades")
      .lean();
    const windowGrades = serializeResultEntryWindow(window).grades;
    logActivity(req, ACTIVITY_ACTIONS.UPDATE_RESULT_ENTRY_WINDOW, {
      academicYear,
      term: evaluationPeriod,
      from: {
        isOpen: Boolean(previousWindow?.isOpen),
        deadlineAt: previousWindow?.deadlineAt ?? null,
        grades: describeGrades(previousWindow?.grades),
      },
      to: {
        isOpen: window.isOpen,
        deadlineAt: window.deadlineAt ?? null,
        grades: describeGrades(windowGrades),
      },
    });
    try {
      await publishResultEntryAnnouncement({
        academicYear,
        evaluationPeriod,
        action: isOpen ? "opened" : "closed",
        deadlineAt: window.deadlineAt,
        grades: windowGrades,
      });
    } catch (announcementError) {
      console.error(
        "Result entry status announcement failed:",
        announcementError.message,
      );
      return res.status(500).json({
        message:
          "Marks-entry access was updated, but the staff announcement could not be sent.",
      });
    }

    return res.status(200).json({
      message: isOpen
        ? `Marks entry opened for ${describeGrades(windowGrades)} for the selected term.`
        : "Marks entry closed for the selected term.",
      window: serializeResultEntryWindow(window),
    });
  } catch (error) {
    if (error.name === "ValidationError" || error.name === "CastError") {
      return res.status(400).json({ message: error.message });
    }
    console.error("Result entry window update failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to update marks-entry access." });
  }
});

academicsRouter.get("/results/admin", async (req, res) => {
  if (!getAdminClaims(req, res)) return;

  const { academicYear, className, evaluationPeriod } = req.query;
  if (
    !isAcademicYear(academicYear) ||
    typeof className !== "string" ||
    !className.trim() ||
    className.length > 100 ||
    !isEvaluationPeriod(evaluationPeriod)
  ) {
    return res.status(400).json({
      message: "Provide a valid academic year, class, and evaluation period.",
    });
  }

  try {
    const subjects = await StudentResult.aggregate([
      {
        $match: {
          academicYear,
          className: className.trim(),
          evaluationPeriod,
        },
      },
      {
        $group: {
          _id: "$subject",
          totalStudents: { $sum: 1 },
          publishedCount: {
            $sum: { $cond: [{ $eq: ["$published", true] }, 1, 0] },
          },
        },
      },
      { $sort: { _id: 1 } },
    ]);
    return res.status(200).json(
      subjects.map((subject) => ({
        subject: subject._id,
        totalStudents: subject.totalStudents,
        publishedCount: subject.publishedCount,
        isPublished:
          subject.totalStudents > 0 &&
          subject.publishedCount === subject.totalStudents,
      })),
    );
  } catch (error) {
    console.error("Admin result summary retrieval failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to retrieve results for publishing." });
  }
});

academicsRouter.post("/results/admin/publish", async (req, res) => {
  const claims = getAdminClaims(req, res);
  if (!claims) return;

  const { academicYear, className, evaluationPeriod, subject } = req.body ?? {};
  if (
    !isAcademicYear(academicYear) ||
    typeof className !== "string" ||
    !className.trim() ||
    className.length > 100 ||
    !isEvaluationPeriod(evaluationPeriod) ||
    typeof subject !== "string" ||
    !subject.trim() ||
    subject.length > 100
  ) {
    return res.status(400).json({
      message: "Provide a valid academic year, class, term, and subject.",
    });
  }

  try {
    const filter = {
      academicYear,
      className: className.trim(),
      evaluationPeriod,
      subject: subject.trim(),
      published: { $ne: true },
    };
    const pendingCount = await StudentResult.countDocuments(filter);
    if (!pendingCount) {
      return res.status(404).json({
        message: "No unpublished results were found for this subject selection.",
      });
    }

    await StudentResult.updateMany(filter, {
      $set: {
        published: true,
        publishedAt: new Date(),
        publishedBy: claims.id,
      },
    });

    logActivity(req, ACTIVITY_ACTIONS.PUBLISH_RESULTS, {
      scope: "subject",
      academicYear,
      term: evaluationPeriod,
      className: className.trim(),
      subject: subject.trim(),
      publishedCount: pendingCount,
    });

    return res.status(200).json({
      message: `${subject.trim()} results published for ${pendingCount} student${pendingCount === 1 ? "" : "s"}.`,
      publishedCount: pendingCount,
    });
  } catch (error) {
    if (error.name === "CastError" || error.name === "ValidationError") {
      return res.status(400).json({ message: error.message });
    }
    console.error("Admin result publishing failed:", error.message);
    return res.status(500).json({ message: "Unable to publish results." });
  }
});

academicsRouter.post("/results/admin/publish-all", async (req, res) => {
  const claims = getAdminClaims(req, res);
  if (!claims) return;

  const { academicYear, evaluationPeriod } = req.body ?? {};
  if (!isAcademicYear(academicYear) || !isEvaluationPeriod(evaluationPeriod)) {
    return res.status(400).json({
      message: "Provide a valid academic year and term.",
    });
  }

  try {
    const termFilter = { academicYear, evaluationPeriod };
    const totalCount = await StudentResult.countDocuments(termFilter);
    if (!totalCount) {
      return res.status(404).json({
        message: "No saved results were found for this academic year and term.",
      });
    }

    const filter = { ...termFilter, published: { $ne: true } };
    const pendingCount = await StudentResult.countDocuments(filter);
    if (!pendingCount) {
      return res.status(200).json({
        message: `All ${totalCount} saved result${totalCount === 1 ? " is" : "s are"} already published.`,
        publishedCount: 0,
      });
    }

    await StudentResult.updateMany(filter, {
      $set: {
        published: true,
        publishedAt: new Date(),
        publishedBy: claims.id,
      },
    });

    logActivity(req, ACTIVITY_ACTIONS.PUBLISH_RESULTS, {
      scope: "all",
      academicYear,
      term: evaluationPeriod,
      publishedCount: pendingCount,
    });

    return res.status(200).json({
      message: `Published ${pendingCount} result${pendingCount === 1 ? "" : "s"} across all classes and subjects for ${evaluationPeriod}, ${academicYear}.`,
      publishedCount: pendingCount,
    });
  } catch (error) {
    if (error.name === "CastError" || error.name === "ValidationError") {
      return res.status(400).json({ message: error.message });
    }
    console.error("Admin bulk result publishing failed:", error.message);
    return res.status(500).json({ message: "Unable to publish all results." });
  }
});

academicsRouter.get("/classes", async (req, res) => {
  if (!getAdminClaims(req, res)) return;

  try {
    const [classrooms, studentCounts] = await Promise.all([
      ClassRoom.find()
        .select("name grade section program stream_number class_teacher status")
        .populate("class_teacher", "first_name last_name staff_id")
        .sort({ grade: 1, program: 1, stream_number: 1, name: 1 })
        .lean(),
      StudentUser.aggregate([
        { $match: { status: { $nin: INACTIVE_STUDENT_STATUSES } } },
        { $group: { _id: "$class", total: { $sum: 1 } } },
      ]),
    ]);

    const countByClass = new Map(
      studentCounts.map((item) => [item._id, item.total]),
    );

    return res.status(200).json(
      classrooms.map((classroom) => ({
        ...classroom,
        totalStudents: countByClass.get(classroom.name) ?? 0,
      })),
    );
  } catch (error) {
    console.error("Academic class retrieval failed:", error.message);
    return res.status(500).json({ message: "Unable to retrieve classes." });
  }
});

academicsRouter.get("/teacher/classes", async (req, res) => {
  const claims = getTeacherClaims(req, res);
  if (!claims) return;

  try {
    const staff = await StaffUser.findById(claims.id)
      .select(
        "assigned_classes assigned_subjects subject_taught class_subject_assignments",
      )
      .lean();
    if (!staff) {
      return res.status(404).json({ message: "Teacher account was not found." });
    }

    const classrooms = await ClassRoom.find({
      status: "Active",
      $or: [
        { name: { $in: staff.assigned_classes ?? [] } },
        { class_teacher: claims.id },
      ],
    })
      .sort({ grade: 1, program: 1, stream_number: 1, name: 1 })
      .lean();
    const studentClasses = classrooms.map((classroom) => classroom.name);
    const [students, subjects] = await Promise.all([
      studentClasses.length
        ? StudentUser.find({
            class: { $in: studentClasses },
            status: { $nin: INACTIVE_STUDENT_STATUSES },
          })
            .select("_id student_id first_name last_name class status")
            .sort({ last_name: 1, first_name: 1 })
            .lean()
        : [],
      Subject.find({ isActive: true }).sort({ name: 1 }).lean(),
    ]);

    return res.status(200).json(
      classrooms.map((classroom) => ({
        _id: classroom._id,
        name: classroom.name,
        grade: classroom.grade,
        section: classroom.section,
        program: classroom.program,
        stream_number: classroom.stream_number,
        isClassTeacher: String(classroom.class_teacher) === claims.id,
        subjects: subjects
          .filter(
            (subject) =>
              (staff.class_subject_assignments?.find(
                (assignment) => assignment.className === classroom.name,
              )?.subjects ??
                (staff.assigned_subjects?.length > 0
                  ? staff.assigned_subjects
                  : staff.subject_taught
                    ? [staff.subject_taught]
                    : [])
              ).includes(subject.name) &&
              subject.section === classroom.section &&
              isSubjectAvailableForClass(subject, classroom),
          )
          .map((subject) => subject.name),
        students: students
          .filter((student) => student.class === classroom.name)
          .map((student) => ({
            id: String(student._id),
            studentId: student.student_id,
            name: `${student.first_name} ${student.last_name}`,
          })),
      })),
    );
  } catch (error) {
    console.error("Teacher result classes retrieval failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to retrieve your assigned classes." });
  }
});

academicsRouter.get("/teacher/class-subjects", async (req, res) => {
  const claims = getTeacherClaims(req, res);
  if (!claims) return;

  try {
    const classrooms = await ClassRoom.find({
      class_teacher: claims.id,
      status: "Active",
    })
      .select("name section program stream_number")
      .sort({ grade: 1, program: 1, stream_number: 1, name: 1 })
      .lean();
    if (!classrooms.length) return res.status(200).json([]);

    const [subjects, teachers] = await Promise.all([
      Subject.find({ isActive: true }).sort({ name: 1 }).lean(),
      StaffUser.find({ assigned_classes: { $in: classrooms.map(({ name }) => name) } })
        .select(
          "first_name last_name gender marital_status phone_number assigned_classes assigned_subjects subject_taught class_subject_assignments",
        )
        .lean(),
    ]);

    const results = classrooms.map((classroom) => {
      const availableSubjects = subjects.filter(
        (subject) =>
          subject.section === classroom.section &&
          isSubjectAvailableForClass(subject, classroom),
      );
      const classSubjects = availableSubjects
        .map((subject) => {
          const assignedTeachers = teachers
            .filter((teacher) => teacher.assigned_classes?.includes(classroom.name))
            .filter((teacher) => {
              const classAssignment = teacher.class_subject_assignments?.find(
                (assignment) => assignment.className === classroom.name,
              );
              const assignedSubjects =
                classAssignment?.subjects ??
                (teacher.assigned_subjects?.length
                  ? teacher.assigned_subjects
                  : teacher.subject_taught
                    ? [teacher.subject_taught]
                    : []);
              return assignedSubjects.includes(subject.name);
            })
            .map((teacher) => ({
              id: String(teacher._id),
              name: `${
                teacher.gender === "Male"
                  ? "Mr. "
                  : teacher.gender === "Female"
                    ? teacher.marital_status === "Married"
                      ? "Mrs. "
                      : teacher.marital_status === "Single"
                        ? "Miss "
                        : ""
                    : ""
              }${teacher.first_name} ${teacher.last_name}`,
              phoneNumber: teacher.phone_number,
            }));

          return {
            name: subject.name,
            teachers: assignedTeachers,
          };
        })
        .filter((subject) => subject.teachers.length > 0);

      return {
        name: classroom.name,
        subjects: classSubjects,
      };
    });

    return res.status(200).json(results);
  } catch (error) {
    console.error("Teacher class subjects retrieval failed:", error.message);
    return res.status(500).json({
      message: "Unable to retrieve subjects and teachers for your classes.",
    });
  }
});

academicsRouter.get("/teacher/students", async (req, res) => {
  const claims = getTeacherClaims(req, res);
  if (!claims) return;

  const { className } = req.query;
  if (typeof className !== "string" || !className.trim() || className.length > 100) {
    return res.status(400).json({
      message: "Provide a valid class to retrieve its students.",
    });
  }

  try {
    const classroom = await ClassRoom.findOne({
      name: className.trim(),
      class_teacher: claims.id,
      status: "Active",
    })
      .select("name section")
      .lean();
    if (!classroom) {
      return res.status(403).json({
        message: "You are not the class teacher for this class.",
      });
    }

    const students = await StudentUser.find({
      class: classroom.name,
      status: { $nin: INACTIVE_STUDENT_STATUSES },
    })
      .select("student_id first_name last_name gender class section")
      .lean();
    const studentIds = students.map((student) => student._id);
    const results = studentIds.length
      ? await StudentResult.find({
          student: { $in: studentIds },
          published: true,
        })
          .select("student grade subject total academicYear evaluationPeriod")
          .lean()
      : [];
    const gradePoints = { A: 5, B: 4, C: 3, D: 2, E: 1, F: 0 };
    const studentPoints = new Map();
    const juniorResults = new Map();
    for (const result of results) {
      const key = String(result.student);
      if (gradePoints[result.grade] !== undefined) {
        const total = studentPoints.get(key) ?? { points: 0, count: 0 };
        total.points += gradePoints[result.grade];
        total.count += 1;
        studentPoints.set(key, total);
      }
      const studentRecords = juniorResults.get(key) ?? [];
      studentRecords.push(result);
      juniorResults.set(key, studentRecords);
    }

    const studentsWithRankMetric = students.map((student) => {
      const section = classroom.section;
      const studentKey = String(student._id);
      const points = studentPoints.get(studentKey);
      const cgpa =
        section !== "Senior"
          ? null
          : points?.count
            ? Number((points.points / points.count).toFixed(2))
            : null;
      const records = juniorResults.get(studentKey) ?? [];
      const latestYear = records
        .map((record) => record.academicYear)
        .sort((first, second) => second.localeCompare(first))[0];
      const termOrder = ["First Term", "Second Term", "Third Term"];
      const latestTerm = latestYear
        ? termOrder
            .filter((term) =>
              records.some(
                (record) =>
                  record.academicYear === latestYear &&
                  record.evaluationPeriod === term,
              ),
            )
            .at(-1)
        : null;
      const aggregate =
        section !== "Junior" || !latestTerm
          ? null
          : calculateJuniorAggregate(
              records.filter(
                (record) =>
                  record.academicYear === latestYear &&
                  record.evaluationPeriod === latestTerm,
              ),
            ).aggregate;

      return {
        studentId: student.student_id,
        name: `${student.first_name} ${student.last_name}`,
        gender: student.gender,
        className: student.class,
        section,
        cgpa,
        aggregate,
      };
    });
    studentsWithRankMetric.sort((first, second) => {
      if (first.section !== second.section) {
        return first.section === "Senior" ? -1 : 1;
      }
      const firstMetric = first.section === "Junior" ? first.aggregate : first.cgpa;
      const secondMetric =
        second.section === "Junior" ? second.aggregate : second.cgpa;
      if (firstMetric === null) return secondMetric === null ? first.name.localeCompare(second.name) : 1;
      if (secondMetric === null) return -1;
      return (
        (first.section === "Junior"
          ? firstMetric - secondMetric
          : secondMetric - firstMetric) || first.name.localeCompare(second.name)
      );
    });

    return res.status(200).json(studentsWithRankMetric);
  } catch (error) {
    console.error("Teacher student list retrieval failed:", error.message);
    return res.status(500).json({
      message: "Unable to retrieve students in your assigned classes.",
    });
  }
});

academicsRouter.get("/teacher/results", async (req, res) => {
  const claims = getTeacherClaims(req, res);
  if (!claims) return;

  const { className, subject, academicYear, evaluationPeriod } = req.query;
  if (
    typeof className !== "string" ||
    typeof subject !== "string" ||
    !isAcademicYear(academicYear) ||
    !["First Term", "Second Term", "Third Term"].includes(evaluationPeriod)
  ) {
    return res.status(400).json({
      message: "Provide a class, subject, academic year, and evaluation period.",
    });
  }

  try {
    const context = await getTeacherClassContext(claims.id, className);
    if (!context || !context.allowedSubjects.includes(subject)) {
      return res
        .status(403)
        .json({ message: "You are not assigned to teach this subject in this class." });
    }

    const activeStudentIds = await StudentUser.distinct("_id", {
      class: className,
      status: { $nin: INACTIVE_STUDENT_STATUSES },
    });
    const results = await StudentResult.find({
      className,
      subject,
      academicYear,
      evaluationPeriod,
      student: { $in: activeStudentIds },
    })
      .select("student testScore examScore total grade updatedAt")
      .lean();

    return res.status(200).json(
      results.map((result) => ({
        studentId: String(result.student),
        testScore: result.testScore,
        examScore: result.examScore,
        total: result.total,
        grade: result.grade,
        updatedAt: result.updatedAt,
      })),
    );
  } catch (error) {
    console.error("Teacher results retrieval failed:", error.message);
    return res.status(500).json({ message: "Unable to retrieve student results." });
  }
});

academicsRouter.post("/teacher/results", async (req, res) => {
  const claims = getTeacherClaims(req, res);
  if (!claims) return;

  const { className, subject, academicYear, evaluationPeriod } = req.body ?? {};
  const entries = req.body?.entries;
  if (
    typeof className !== "string" ||
    typeof subject !== "string" ||
    !isAcademicYear(academicYear) ||
    !["First Term", "Second Term", "Third Term"].includes(evaluationPeriod) ||
    !Array.isArray(entries) ||
    !entries.length
  ) {
    return res.status(400).json({
      message: "Provide a class, subject, year, term, and at least one result.",
    });
  }

  const studentIds = entries.map((entry) => entry?.studentId);
  if (
    studentIds.some(
      (studentId) =>
        typeof studentId !== "string" || !mongoose.isValidObjectId(studentId),
    ) ||
    new Set(studentIds).size !== studentIds.length
  ) {
    return res
      .status(400)
      .json({ message: "Each result must contain a unique valid student ID." });
  }

  const validEntries = [];
  for (const entry of entries) {
    const testScore = entry.testScore;
    const examScore = entry.examScore;
    if (
      typeof testScore !== "number" ||
      typeof examScore !== "number" ||
      !Number.isFinite(testScore) ||
      !Number.isFinite(examScore) ||
      testScore < 0 ||
      testScore > 30 ||
      examScore < 0 ||
      examScore > 70
    ) {
      return res.status(400).json({
        message: "Test scores must be 0-30 and exam scores must be 0-70.",
      });
    }
    validEntries.push({ studentId: entry.studentId, testScore, examScore });
  }

  try {
    const entryWindow = await ResultEntryWindow.findOne({
      academicYear,
      evaluationPeriod,
    })
      .select("isOpen deadlineAt grades")
      .lean();
    const entryAccess = serializeResultEntryWindow(entryWindow);
    if (!entryAccess.isOpen) {
      return res.status(403).json({
        message: entryAccess.deadlineAt
          ? "Marks entry is closed or its deadline has passed for this term."
          : "The administrator has not opened marks entry for this term.",
      });
    }

    const context = await getTeacherClassContext(claims.id, className);
    if (!context || !context.allowedSubjects.includes(subject)) {
      return res
        .status(403)
        .json({ message: "You are not assigned to teach this subject in this class." });
    }
    if (!isGradeInEntryWindow(entryAccess, context.classroom.grade)) {
      return res.status(403).json({
        message: `Marks entry is open only for ${describeGrades(entryAccess.grades)}, so marks for ${className} cannot be entered yet.`,
      });
    }

    const students = await StudentUser.find({
      _id: { $in: studentIds },
      class: className,
      status: { $nin: INACTIVE_STUDENT_STATUSES },
    })
      .select("_id student_id first_name last_name")
      .lean();
    if (students.length !== studentIds.length) {
      return res.status(400).json({
        message: "One or more students are not active members of this class.",
      });
    }

    const studentById = new Map(
      students.map((student) => [String(student._id), student]),
    );
    const previousResults = await StudentResult.find({
      student: { $in: studentIds },
      className,
      subject,
      academicYear,
      evaluationPeriod,
    })
      .select("student testScore examScore total grade")
      .lean();
    const previousByStudent = new Map(
      previousResults.map((result) => [String(result.student), result]),
    );
    const operations = validEntries.map((entry) => {
      const student = studentById.get(entry.studentId);
      const total = Number((entry.testScore + entry.examScore).toFixed(2));
      return {
        updateOne: {
          filter: {
            student: student._id,
            className,
            subject,
            academicYear,
            evaluationPeriod,
          },
          update: {
            $set: {
              studentId: student.student_id,
              studentName: `${student.first_name} ${student.last_name}`,
              testScore: entry.testScore,
              examScore: entry.examScore,
              total,
              grade: getResultGrade(total),
              enteredBy: claims.id,
              published: false,
              publishedAt: null,
              publishedBy: null,
            },
          },
          upsert: true,
        },
      };
    });

    await StudentResult.bulkWrite(operations);

    const gradeChanges = validEntries
      .map((entry) => {
        const student = studentById.get(entry.studentId);
        const previous = previousByStudent.get(entry.studentId);
        const total = Number((entry.testScore + entry.examScore).toFixed(2));
        if (
          previous &&
          previous.testScore === entry.testScore &&
          previous.examScore === entry.examScore
        ) {
          return null;
        }
        return {
          studentId: String(student._id),
          studentNumber: student.student_id,
          studentName: `${student.first_name} ${student.last_name}`,
          oldScore: previous
            ? {
                testScore: previous.testScore,
                examScore: previous.examScore,
                total: previous.total,
                grade: previous.grade,
              }
            : null,
          newScore: {
            testScore: entry.testScore,
            examScore: entry.examScore,
            total,
            grade: getResultGrade(total),
          },
        };
      })
      .filter(Boolean);
    if (gradeChanges.length) {
      logActivity(req, ACTIVITY_ACTIONS.UPDATE_GRADE, {
        className,
        subject,
        academicYear,
        term: evaluationPeriod,
        changedCount: gradeChanges.length,
        changes: gradeChanges,
      });
    }

    return res.status(200).json({
      message: `Saved results for ${validEntries.length} student${validEntries.length === 1 ? "" : "s"}.`,
      savedCount: validEntries.length,
    });
  } catch (error) {
    if (error.name === "ValidationError" || error.name === "CastError") {
      return res.status(400).json({ message: error.message });
    }
    console.error("Teacher results save failed:", error.message);
    return res.status(500).json({ message: "Unable to save student results." });
  }
});

academicsRouter.get("/teacher/success-radar", async (req, res) => {
  const claims = getTeacherClaims(req, res);
  if (!claims) return;

  const { className } = req.query;
  if (
    typeof className !== "string" ||
    !className.trim() ||
    className.length > 100
  ) {
    return res.status(400).json({ message: "Provide a valid class." });
  }

  try {
    const classroom = await ClassRoom.findOne({
      name: className.trim(),
      status: "Active",
      class_teacher: claims.id,
    })
      .select("name")
      .lean();
    if (!classroom) {
      return res.status(403).json({
        message: "Only the class teacher can view this class success radar.",
      });
    }

    const period = getAcademicPeriod();
    const evaluationPeriod = period.term || TERMS[TERMS.length - 1];
    const academicYear = getAcademicYearLabel(period.academicYear);
    const previousPeriod = getPreviousAcademicPeriod(
      academicYear,
      evaluationPeriod,
    );
    const startYear = Number(academicYear.slice(0, 4));
    const { start: yearStart, end: yearEnd } = getAcademicYearRange(startYear);

    const students = await StudentUser.find({
      class: classroom.name,
      status: { $nin: INACTIVE_STUDENT_STATUSES },
    })
      .select("_id student_id first_name last_name")
      .sort({ last_name: 1, first_name: 1 })
      .lean();
    const studentIds = students.map((student) => student._id);

    const [currentResults, previousResults, remarks, sessions, followUps] =
      studentIds.length
        ? await Promise.all([
            StudentResult.find({
              student: { $in: studentIds },
              className: classroom.name,
              academicYear,
              evaluationPeriod,
            })
              .select("student subject total")
              .lean(),
            StudentResult.find({
              student: { $in: studentIds },
              className: classroom.name,
              academicYear: previousPeriod.academicYear,
              evaluationPeriod: previousPeriod.evaluationPeriod,
            })
              .select("student subject total")
              .lean(),
            StudentResultRemark.find({
              student: { $in: studentIds },
              className: classroom.name,
              academicYear,
              evaluationPeriod,
            })
              .select("student remark")
              .lean(),
            AttendanceSession.find({
              classroom: classroom._id,
              date: { $gte: yearStart, $lt: yearEnd },
            })
              .select("date entries secondCallSavedAt term")
              .lean(),
            StudentSuccessFollowUp.find({
              student: { $in: studentIds },
              className: classroom.name,
              $or: [
                { status: "Open" },
                { academicYear, evaluationPeriod },
              ],
            })
              .sort({ createdAt: -1 })
              .select(
                "student action details status academicYear evaluationPeriod createdAt resolvedAt",
              )
              .lean(),
          ])
        : [[], [], [], [], []];

    const resultsByStudent = new Map();
    for (const result of currentResults) {
      const key = String(result.student);
      resultsByStudent.set(key, [...(resultsByStudent.get(key) ?? []), result]);
    }
    const previousResultsByStudent = new Map();
    for (const result of previousResults) {
      const key = String(result.student);
      previousResultsByStudent.set(key, [
        ...(previousResultsByStudent.get(key) ?? []),
        result,
      ]);
    }
    const remarksByStudent = new Map(
      remarks.map((remark) => [String(remark.student), remark.remark]),
    );
    const completedDaysByStudent = new Map();
    const attendedDaysByStudent = new Map();
    for (const session of sessions) {
      if (
        !session.secondCallSavedAt ||
        (session.term || getAcademicPeriod(session.date).term) !==
          evaluationPeriod
      ) {
        continue;
      }

      for (const entry of session.entries) {
        const key = String(entry.student);
        completedDaysByStudent.set(
          key,
          (completedDaysByStudent.get(key) ?? 0) + 1,
        );
        if (entry.firstCall || entry.secondCall) {
          attendedDaysByStudent.set(
            key,
            (attendedDaysByStudent.get(key) ?? 0) + 1,
          );
        }
      }
    }
    const followUpsByStudent = new Map();
    for (const followUp of followUps) {
      const key = String(followUp.student);
      followUpsByStudent.set(key, [
        ...(followUpsByStudent.get(key) ?? []),
        {
          _id: String(followUp._id),
          action: followUp.action,
          details: followUp.details,
          status: followUp.status,
          academicYear: followUp.academicYear,
          evaluationPeriod: followUp.evaluationPeriod,
          createdAt: followUp.createdAt,
          resolvedAt: followUp.resolvedAt,
        },
      ]);
    }

    const radarStudents = students.map((student) => {
      const key = String(student._id);
      const studentResults = resultsByStudent.get(key) ?? [];
      const previousStudentResults = previousResultsByStudent.get(key) ?? [];
      const currentAverage = getAverage(studentResults);
      const previousAverage = getAverage(previousStudentResults);
      const previousBySubject = new Map(
        previousStudentResults.map((result) => [result.subject, result]),
      );
      const comparableCurrentResults = studentResults.filter((result) =>
        previousBySubject.has(result.subject),
      );
      const comparablePreviousResults = comparableCurrentResults.map(
        (result) => previousBySubject.get(result.subject),
      );
      const comparableCurrentAverage = getAverage(comparableCurrentResults);
      const comparablePreviousAverage = getAverage(comparablePreviousResults);
      const completedDays = completedDaysByStudent.get(key) ?? 0;
      const attendedDays = attendedDaysByStudent.get(key) ?? 0;
      const attendanceRate = completedDays
        ? Math.round((attendedDays / completedDays) * 1000) / 10
        : null;
      const alerts = [];

      if (completedDays >= 5 && attendanceRate < 85) {
        alerts.push({
          type: "attendance",
          severity: attendanceRate < 70 ? "high" : "medium",
          message: `Term attendance is ${attendanceRate}% (${attendedDays} of ${completedDays} completed days).`,
        });
      }
      if (studentResults.length >= 2 && currentAverage < 50) {
        alerts.push({
          type: "low-results",
          severity: currentAverage < 40 ? "high" : "medium",
          message: `Current term average is ${currentAverage}% across ${studentResults.length} subjects.`,
        });
      }
      if (
        comparableCurrentResults.length >= 2 &&
        comparablePreviousAverage - comparableCurrentAverage >= 10
      ) {
        alerts.push({
          type: "falling-results",
          severity:
            comparablePreviousAverage - comparableCurrentAverage >= 20
              ? "high"
              : "medium",
          message: `Average fell ${Number(
            (
              comparablePreviousAverage - comparableCurrentAverage
            ).toFixed(1),
          )} points across ${comparableCurrentResults.length} matching subjects.`,
        });
      }

      const hasHighAlert = alerts.some((alert) => alert.severity === "high");
      const hasEnoughEvidence =
        completedDays >= 5 || studentResults.length >= 2;
      const status = hasHighAlert || alerts.length > 1
        ? "High priority"
        : alerts.length
          ? "Monitor"
          : hasEnoughEvidence
            ? "On track"
            : "Insufficient data";

      return {
        studentId: key,
        studentNumber: student.student_id,
        name: `${student.first_name} ${student.last_name}`,
        currentAverage,
        currentSubjects: studentResults.length,
        previousAverage,
        previousSubjects: previousStudentResults.length,
        attendanceRate,
        attendedDays,
        completedDays,
        teacherRemark: remarksByStudent.get(key) || "",
        alerts,
        status,
        followUps: followUpsByStudent.get(key) ?? [],
      };
    });

    return res.status(200).json({
      className: classroom.name,
      academicYear,
      evaluationPeriod,
      previousPeriod,
      students: radarStudents,
      thresholds: {
        minimumCompletedAttendanceDays: 5,
        attendancePercent: 85,
        minimumResultSubjects: 2,
        lowAveragePercent: 50,
        resultDropPoints: 10,
      },
    });
  } catch (error) {
    console.error("Student success radar retrieval failed:", error.message);
    return res.status(500).json({
      message: "Unable to retrieve the student success radar.",
    });
  }
});

academicsRouter.post("/teacher/success-radar/follow-ups", async (req, res) => {
  const claims = getTeacherClaims(req, res);
  if (!claims) return;

  const {
    className,
    studentId,
    academicYear,
    evaluationPeriod,
    action,
    details,
  } = req.body ?? {};
  if (
    typeof className !== "string" ||
    !className.trim() ||
    className.length > 100 ||
    typeof studentId !== "string" ||
    !mongoose.isValidObjectId(studentId) ||
    !isAcademicYear(academicYear) ||
    !isEvaluationPeriod(evaluationPeriod) ||
    !followUpActions.includes(action) ||
    typeof details !== "string" ||
    !details.trim() ||
    details.trim().length > 1000
  ) {
    return res.status(400).json({
      message: "Provide valid follow-up details for a student and term.",
    });
  }

  try {
    const classroom = await ClassRoom.findOne({
      name: className.trim(),
      status: "Active",
      class_teacher: claims.id,
    })
      .select("name")
      .lean();
    if (!classroom) {
      return res.status(403).json({
        message: "Only the class teacher can record follow-up actions.",
      });
    }
    const student = await StudentUser.findOne({
      _id: studentId,
      class: classroom.name,
      status: { $nin: INACTIVE_STUDENT_STATUSES },
    })
      .select("_id")
      .lean();
    if (!student) {
      return res.status(404).json({
        message: "The student is not an active member of this class.",
      });
    }

    const followUp = await StudentSuccessFollowUp.create({
      student: student._id,
      className: classroom.name,
      academicYear,
      evaluationPeriod,
      action,
      details: details.trim(),
      createdBy: claims.id,
    });
    return res.status(201).json({
      _id: String(followUp._id),
      action: followUp.action,
      details: followUp.details,
      status: followUp.status,
      academicYear: followUp.academicYear,
      evaluationPeriod: followUp.evaluationPeriod,
      createdAt: followUp.createdAt,
      resolvedAt: followUp.resolvedAt,
    });
  } catch (error) {
    if (error.name === "ValidationError" || error.name === "CastError") {
      return res.status(400).json({ message: error.message });
    }
    console.error("Student success follow-up save failed:", error.message);
    return res.status(500).json({
      message: "Unable to save the follow-up action.",
    });
  }
});

academicsRouter.patch(
  "/teacher/success-radar/follow-ups/:followUpId/resolve",
  async (req, res) => {
    const claims = getTeacherClaims(req, res);
    if (!claims) return;

    if (!mongoose.isValidObjectId(req.params.followUpId)) {
      return res.status(400).json({ message: "A valid follow-up is required." });
    }

    try {
      const followUp = await StudentSuccessFollowUp.findById(
        req.params.followUpId,
      );
      if (!followUp) {
        return res.status(404).json({ message: "Follow-up was not found." });
      }
      const classroom = await ClassRoom.findOne({
        name: followUp.className,
        status: "Active",
        class_teacher: claims.id,
      })
        .select("_id")
        .lean();
      if (!classroom) {
        return res.status(403).json({
          message: "Only the class teacher can resolve this follow-up.",
        });
      }
      if (followUp.status !== "Resolved") {
        followUp.status = "Resolved";
        followUp.resolvedAt = new Date();
        await followUp.save();
      }

      return res.status(200).json({
        _id: String(followUp._id),
        status: followUp.status,
        resolvedAt: followUp.resolvedAt,
      });
    } catch (error) {
      console.error("Student success follow-up update failed:", error.message);
      return res.status(500).json({
        message: "Unable to update the follow-up action.",
      });
    }
  },
);

academicsRouter.get("/teacher/result-remarks", async (req, res) => {
  const claims = getTeacherClaims(req, res);
  if (!claims) return;

  const { className, academicYear, evaluationPeriod } = req.query;
  if (
    typeof className !== "string" ||
    !className.trim() ||
    className.length > 100 ||
    !isAcademicYear(academicYear) ||
    !["First Term", "Second Term", "Third Term"].includes(evaluationPeriod)
  ) {
    return res.status(400).json({
      message: "Provide a class, academic year, and evaluation period.",
    });
  }

  try {
    const classroom = await ClassRoom.findOne({
      name: className.trim(),
      status: "Active",
      class_teacher: claims.id,
    })
      .select("name")
      .lean();
    if (!classroom) {
      return res
        .status(403)
        .json({ message: "Only the class teacher can manage student remarks." });
    }

    const students = await StudentUser.find({
      class: classroom.name,
      status: { $nin: INACTIVE_STUDENT_STATUSES },
    })
      .select("_id")
      .lean();
    const remarks = students.length
      ? await StudentResultRemark.find({
          student: { $in: students.map((student) => student._id) },
          className: classroom.name,
          academicYear,
          evaluationPeriod,
        })
          .select("student remark")
          .lean()
      : [];

    return res.status(200).json(
      remarks.map((entry) => ({
        studentId: String(entry.student),
        remark: entry.remark,
      })),
    );
  } catch (error) {
    console.error("Teacher result remarks retrieval failed:", error.message);
    return res.status(500).json({ message: "Unable to retrieve student remarks." });
  }
});

academicsRouter.post("/teacher/result-remarks", async (req, res) => {
  const claims = getTeacherClaims(req, res);
  if (!claims) return;

  const { className, academicYear, evaluationPeriod } = req.body ?? {};
  const entries = req.body?.entries;
  if (
    typeof className !== "string" ||
    !className.trim() ||
    className.length > 100 ||
    !isAcademicYear(academicYear) ||
    !["First Term", "Second Term", "Third Term"].includes(evaluationPeriod) ||
    !Array.isArray(entries) ||
    !entries.length
  ) {
    return res.status(400).json({
      message: "Provide a class, academic year, evaluation period, and student remarks.",
    });
  }

  const studentIds = entries.map((entry) => entry?.studentId);
  if (
    studentIds.some(
      (studentId) =>
        typeof studentId !== "string" || !mongoose.isValidObjectId(studentId),
    ) ||
    new Set(studentIds).size !== studentIds.length ||
    entries.some(
      (entry) =>
        typeof entry.remark !== "string" ||
        entry.remark.trim().length > 250,
    )
  ) {
    return res.status(400).json({
      message: "Each student must have a unique valid ID and a remark of no more than 250 characters.",
    });
  }

  try {
    const classroom = await ClassRoom.findOne({
      name: className.trim(),
      status: "Active",
      class_teacher: claims.id,
    })
      .select("name")
      .lean();
    if (!classroom) {
      return res
        .status(403)
        .json({ message: "Only the class teacher can manage student remarks." });
    }

    const students = await StudentUser.find({
      _id: { $in: studentIds },
      class: classroom.name,
      status: { $nin: INACTIVE_STUDENT_STATUSES },
    })
      .select("_id")
      .lean();
    if (students.length !== studentIds.length) {
      return res.status(400).json({
        message: "One or more students are not active members of this class.",
      });
    }

    const previousRemarks = await StudentResultRemark.find({
      student: { $in: studentIds },
      className: classroom.name,
      academicYear,
      evaluationPeriod,
    })
      .select("student remark")
      .lean();
    const previousRemarkByStudent = new Map(
      previousRemarks.map((remark) => [String(remark.student), remark.remark]),
    );
    const operations = entries.map((entry) => ({
      updateOne: {
        filter: {
          student: entry.studentId,
          className: classroom.name,
          academicYear,
          evaluationPeriod,
        },
        update: {
          $set: {
            remark: entry.remark.trim(),
            enteredBy: claims.id,
          },
        },
        upsert: true,
      },
    }));
    await StudentResultRemark.bulkWrite(operations);
    const remarkChanges = entries
      .map((entry) => ({
        studentId: entry.studentId,
        from: previousRemarkByStudent.get(entry.studentId) ?? null,
        to: entry.remark.trim(),
      }))
      .filter((change) => (change.from ?? "") !== change.to);
    if (remarkChanges.length) {
      logActivity(req, ACTIVITY_ACTIONS.UPDATE_RESULT_REMARKS, {
        className: classroom.name,
        academicYear,
        term: evaluationPeriod,
        changedCount: remarkChanges.length,
        changes: remarkChanges,
      });
    }

    return res.status(200).json({
      message: `Saved remarks for ${entries.length} student${entries.length === 1 ? "" : "s"}.`,
      savedCount: entries.length,
    });
  } catch (error) {
    if (error.name === "ValidationError" || error.name === "CastError") {
      return res.status(400).json({ message: error.message });
    }
    console.error("Teacher result remarks save failed:", error.message);
    return res.status(500).json({ message: "Unable to save student remarks." });
  }
});

academicsRouter.get("/teacher/exams", async (req, res) => {
  const claims = getTeacherClaims(req, res);
  if (!claims) return;

  try {
    const staff = await StaffUser.findById(claims.id)
      .select("assigned_classes")
      .lean();
    if (!staff) {
      return res.status(404).json({ message: "Teacher account was not found." });
    }

    const sections = staff.assigned_classes?.length
      ? await ClassRoom.distinct("section", {
          name: { $in: staff.assigned_classes },
          status: "Active",
        })
      : [];
    if (!sections.length) return res.status(200).json([]);

    const exams = await Exam.find({
      section: { $in: [...sections, "Both"] },
    })
      .sort({ startDate: 1, title: 1 })
      .lean();
    return res.status(200).json(exams.map(serializeExam));
  } catch (error) {
    console.error("Teacher exam retrieval failed:", error.message);
    return res.status(500).json({ message: "Unable to retrieve scheduled exams." });
  }
});

academicsRouter.get("/student/exams", async (req, res) => {
  const claims = getStudentClaims(req, res);
  if (!claims) return;

  try {
    const student = await StudentUser.findById(claims.id)
      .select("section")
      .lean();
    if (!student) {
      return res.status(404).json({ message: "Student account was not found." });
    }

    const exams = await Exam.find({
      section: { $in: [student.section, "Both"] },
    })
      .sort({ startDate: 1, title: 1 })
      .lean();
    return res.status(200).json(exams.map(serializeExam));
  } catch (error) {
    console.error("Student exam retrieval failed:", error.message);
    return res.status(500).json({ message: "Unable to retrieve scheduled exams." });
  }
});

academicsRouter.get("/subjects", async (req, res) => {
  if (!getAdminClaims(req, res)) return;

  try {
    const subjects = await Subject.find({ isActive: true })
      .sort({ section: 1, name: 1 })
      .lean();
    return res.status(200).json(subjects);
  } catch (error) {
    console.error("Academic subject retrieval failed:", error.message);
    return res.status(500).json({ message: "Unable to retrieve subjects." });
  }
});

academicsRouter.post("/subjects", async (req, res) => {
  if (!getAdminClaims(req, res)) return;

  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const { section } = req.body ?? {};
  const programs = Array.isArray(req.body?.programs)
    ? [...new Set(req.body.programs)]
    : [];
  const validPrograms =
    section === "Junior"
      ? [..."ABCDEFGHIJKLM"]
      : section === "Senior"
        ? [
            "Science",
            "Arts",
            "Commerce",
            "Agric",
            "Home Economics",
            "Technical",
          ]
        : [];

  if (
    !name ||
    name.length > 100 ||
    !["Junior", "Senior"].includes(section) ||
    !programs.length ||
    programs.some((program) => !validPrograms.includes(program))
  ) {
    return res.status(400).json({
      message: "Provide a subject name, section, and valid class programs.",
    });
  }

  try {
    const subjectsInSection = await Subject.find({ section });
    const existing = subjectsInSection.find(
      (subject) => subject.name.toLowerCase() === name.toLowerCase(),
    );
    if (existing?.isActive) {
      return res.status(409).json({
        message: "A subject with this name already exists in this section.",
      });
    }

    const subject = existing
      ? await Subject.findByIdAndUpdate(
          existing._id,
          { $set: { name, programs, isActive: true } },
          { new: true, runValidators: true },
        )
      : await Subject.create({ name, section, programs });
    logActivity(req, ACTIVITY_ACTIONS.CREATE_SUBJECT, {
      subjectId: subject._id,
      name: subject.name,
      section: subject.section,
      programs: subject.programs,
      reactivated: Boolean(existing),
    });

    return res.status(201).json({
      message: "Subject added successfully.",
      subject,
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({
        message: "A subject with this name already exists in this section.",
      });
    }
    if (error.name === "ValidationError" || error.name === "CastError") {
      return res.status(400).json({ message: error.message });
    }
    console.error("Academic subject creation failed:", error.message);
    return res.status(500).json({ message: "Unable to add the subject." });
  }
});

academicsRouter.delete("/subjects/:id", async (req, res) => {
  if (!getAdminClaims(req, res)) return;
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: "Invalid subject ID." });
  }

  try {
    const subject = await Subject.findOne({
      _id: req.params.id,
      isActive: true,
    });
    if (!subject) {
      return res.status(404).json({ message: "Subject was not found." });
    }

    const staffMembers = await StaffUser.find({
      $or: [
        { subject_taught: subject.name },
        { assigned_subjects: subject.name },
        { "class_subject_assignments.subjects": subject.name },
      ],
    })
      .select("subject_taught assigned_subjects class_subject_assignments")
      .lean();
    const operations = staffMembers.map((staff) => {
      const remainingAssignments = (staff.assigned_subjects ?? []).filter(
        (name) => name !== subject.name,
      );
      const update = {
        $pull: {
          assigned_subjects: subject.name,
          "class_subject_assignments.$[].subjects": subject.name,
        },
      };
      if (staff.subject_taught === subject.name) {
        update.$set = {
          subject_taught: remainingAssignments[0] ?? "Unassigned",
        };
      }
      return {
        updateOne: {
          filter: { _id: staff._id },
          update,
        },
      };
    });
    if (operations.length) {
      await StaffUser.bulkWrite(operations);
    }

    subject.isActive = false;
    await subject.save();
    logActivity(req, ACTIVITY_ACTIONS.DELETE_SUBJECT, {
      subjectId: subject._id,
      name: subject.name,
      section: subject.section,
      affectedStaffCount: operations.length,
    });

    return res.status(200).json({
      message: "Subject deleted and removed from staff assignments.",
      subjectId: String(subject._id),
    });
  } catch (error) {
    console.error("Academic subject deletion failed:", error.message);
    return res.status(500).json({ message: "Unable to delete the subject." });
  }
});

academicsRouter.get("/exams", async (req, res) => {
  if (!getAdminClaims(req, res)) return;

  try {
    const exams = await Exam.find()
      .sort({ startDate: 1, title: 1 })
      .lean();
    return res.status(200).json(exams.map(serializeExam));
  } catch (error) {
    console.error("Academic exam retrieval failed:", error.message);
    return res.status(500).json({ message: "Unable to retrieve exams." });
  }
});

academicsRouter.post("/exams", async (req, res) => {
  if (!getAdminClaims(req, res)) return;

  const title =
    typeof req.body?.title === "string" ? req.body.title.trim() : "";
  const startDate = parseDateOnly(req.body?.startDate);
  const endDate = parseDateOnly(req.body?.endDate);
  const { section } = req.body ?? {};

  if (
    !title ||
    !startDate ||
    !endDate ||
    !["Junior", "Senior", "Both"].includes(section)
  ) {
    return res.status(400).json({
      message: "Provide an exam title, valid start and end dates, and section.",
    });
  }
  if (endDate < startDate) {
    return res.status(400).json({
      message: "Exam end date must be on or after the start date.",
    });
  }

  try {
    const exam = await Exam.create({ title, startDate, endDate, section });
    logActivity(req, ACTIVITY_ACTIONS.CREATE_EXAM, {
      examId: exam._id,
      title: exam.title,
      section: exam.section,
      startDate: exam.startDate,
      endDate: exam.endDate,
    });
    return res.status(201).json({
      message: "Exam created successfully.",
      exam: serializeExam(exam.toObject()),
    });
  } catch (error) {
    if (error.name === "ValidationError" || error.name === "CastError") {
      return res.status(400).json({ message: error.message });
    }
    console.error("Academic exam creation failed:", error.message);
    return res.status(500).json({ message: "Unable to create the exam." });
  }
});

academicsRouter.post("/classes", async (req, res) => {
  if (!getAdminClaims(req, res)) return;

  const grade = Number(req.body?.grade);
  const { section, program } = req.body ?? {};
  const streamNumber =
    req.body?.stream_number === "" || req.body?.stream_number === undefined
      ? undefined
      : Number(req.body.stream_number);
  const isJuniorProgram =
    typeof program === "string" && [..."ABCDEFGHIJKLM"].includes(program);
  const isSeniorProgram = [
    "Science",
    "Arts",
    "Commerce",
    "Agric",
    "Home Economics",
    "Technical",
  ].includes(program);

  if (
    !Number.isInteger(grade) ||
    !["Junior", "Senior"].includes(section) ||
    (section === "Junior" && (grade < 7 || grade > 9 || !isJuniorProgram)) ||
    (section === "Senior" && (grade < 10 || grade > 12 || !isSeniorProgram)) ||
    (section === "Junior" && streamNumber !== undefined) ||
    (section === "Senior" &&
      program !== "Technical" &&
      ![1, 2].includes(streamNumber)) ||
    (program === "Technical" && streamNumber !== undefined)
  ) {
    return res.status(400).json({
      message: "Provide a valid grade, section, program, and stream combination.",
    });
  }

  const name = `Grade ${grade} ${program}${
    streamNumber === undefined ? "" : ` ${streamNumber}`
  }`;

  try {
    const classroom = await ClassRoom.create({
      name,
      grade,
      section,
      program,
      ...(streamNumber === undefined ? {} : { stream_number: streamNumber }),
    });
    logActivity(req, ACTIVITY_ACTIONS.CREATE_CLASS, {
      classId: classroom._id,
      name: classroom.name,
      section: classroom.section,
      grade: classroom.grade,
      program: classroom.program,
    });

    return res.status(201).json({
      message: "Class created successfully.",
      classroom: { ...classroom.toObject(), totalStudents: 0 },
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ message: "This class already exists." });
    }
    if (error.name === "ValidationError" || error.name === "CastError") {
      return res.status(400).json({ message: error.message });
    }
    console.error("Academic class creation failed:", error.message);
    return res.status(500).json({ message: "Unable to create the class." });
  }
});

export default academicsRouter;
