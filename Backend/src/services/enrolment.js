// Class history and moving students between classes.
import ClassEnrolment from "../models/classEnrolment.js";
import ClassRoom from "../models/classRoom.js";
import StudentResult from "../models/studentResult.js";
import StudentResultRemark from "../models/studentResultRemark.js";
import StudentUser, {
  getAlumniAccessExpiry,
  INACTIVE_STUDENT_STATUSES,
} from "../models/studentUser.js";
import { getAcademicPeriod } from "../utils/academicPeriod.js";

export class EnrolmentError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.statusCode = statusCode;
  }
}

/** "2026/2027", the format results use, for the year a date falls in. */
export const getFullAcademicYear = (date = new Date()) => {
  const startYear = Number(getAcademicPeriod(date).academicYear.slice(0, 4));
  return `${startYear}/${startYear + 1}`;
};

const parseEnrolmentDate = (value, fallback) => {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value)) {
    const date = new Date(`${value.slice(0, 10)}T00:00:00.000Z`);
    if (!Number.isNaN(date.getTime())) return date;
  }
  return fallback ?? new Date();
};

const getClassDetails = async (className) => {
  const classroom = await ClassRoom.findOne({ name: className })
    .select("name grade section program stream_number status")
    .lean();
  return {
    className,
    grade: classroom?.grade ?? null,
    section: classroom?.section ?? null,
  };
};

/** Opens a student's first history entry, e.g. at registration. */
export const recordEnrolmentStart = async (
  student,
  { startReason = "admission", performedBy = null, note = "", startDate } = {},
) => {
  const start = startDate ?? parseEnrolmentDate(student.enrollment_date, new Date());
  return ClassEnrolment.create({
    student: student._id,
    ...(await getClassDetails(student.class)),
    academicYear: getFullAcademicYear(start),
    startDate: start,
    startReason,
    performedBy,
    note,
  });
};

/**
 * The student's current history entry. Students registered before class
 * history existed get one made from their record.
 */
export const ensureCurrentEnrolment = async (student) => {
  const current = await ClassEnrolment.findOne({
    student: student._id,
    isCurrent: true,
  });
  if (current) return current;
  try {
    return await recordEnrolmentStart(student, {
      startDate: parseEnrolmentDate(student.enrollment_date, student.createdAt),
    });
  } catch (error) {
    // Two requests can race to create it; the other one won.
    if (error.code === 11000) {
      return ClassEnrolment.findOne({ student: student._id, isCurrent: true });
    }
    throw error;
  }
};

/** Ends the current history entry. */
export const closeEnrolment = async (
  student,
  { endReason, endDate = new Date(), performedBy = null, runId = null },
) => {
  const current = await ensureCurrentEnrolment(student);
  current.endDate = endDate;
  current.isCurrent = false;
  current.endReason = endReason;
  if (runId) current.closedByRun = runId;
  if (performedBy && !current.performedBy) current.performedBy = performedBy;
  await current.save();
  return current;
};

/** Ends the current entry and starts one in another (or the same) class. */
export const changeEnrolment = async (
  student,
  toClassName,
  {
    startReason,
    endReason = startReason,
    date = new Date(),
    academicYear,
    performedBy = null,
    note = "",
    runId = null,
  },
) => {
  await closeEnrolment(student, { endReason, endDate: date, performedBy, runId });
  return ClassEnrolment.create({
    student: student._id,
    ...(await getClassDetails(toClassName)),
    academicYear: academicYear ?? getFullAcademicYear(date),
    startDate: date,
    startReason,
    performedBy,
    note,
    openedByRun: runId,
  });
};

/**
 * Whether results move with a student between these classes. Junior
 * classes in a grade all take the same subjects (A, B, ... are only class
 * letters), so any Junior class in the same grade qualifies. Senior classes
 * must also be in the same programme (Science 1 → Science 2).
 */
export const isSameStream = (fromClassroom, toClassroom) =>
  Boolean(fromClassroom && toClassroom) &&
  fromClassroom.name !== toClassroom.name &&
  fromClassroom.grade === toClassroom.grade &&
  fromClassroom.section === toClassroom.section &&
  (fromClassroom.section === "Junior" ||
    fromClassroom.program === toClassroom.program);

/**
 * Moves a student's results and teacher remarks for one academic year to
 * another class. A record the new class already has for the same subject
 * and term is kept, and the old one stays where it was.
 */
const moveYearRecords = async (studentId, fromClassName, toClassName, academicYear) => {
  let moved = 0;
  let kept = 0;
  for (const [Model, keyFields] of [
    [StudentResult, ["subject", "evaluationPeriod"]],
    [StudentResultRemark, ["evaluationPeriod"]],
  ]) {
    const records = await Model.find({
      student: studentId,
      className: fromClassName,
      academicYear,
    })
      .select(["_id", ...keyFields].join(" "))
      .lean();
    for (const record of records) {
      const conflict = await Model.exists({
        student: studentId,
        className: toClassName,
        academicYear,
        ...Object.fromEntries(keyFields.map((field) => [field, record[field]])),
      });
      if (conflict) {
        kept += 1;
        continue;
      }
      await Model.updateOne({ _id: record._id }, { $set: { className: toClassName } });
      if (Model === StudentResult) moved += 1;
    }
  }
  return { movedResults: moved, keptInOldClass: kept };
};

/**
 * Moves a student to another class during the year. This year's results
 * move with the student to another Junior class in the same grade, or to a
 * Senior class in the same grade and programme.
 */
export const moveStudentToClass = async (
  studentId,
  toClassName,
  { performedBy = null, note = "", date = new Date() } = {},
) => {
  const student = await StudentUser.findById(studentId);
  if (!student) throw new EnrolmentError("Student was not found.", 404);
  if (INACTIVE_STUDENT_STATUSES.includes(student.status)) {
    throw new EnrolmentError("Only current students can be moved to another class.", 409);
  }
  if (student.class === toClassName) {
    throw new EnrolmentError("The student is already in that class.");
  }

  const [fromClassroom, toClassroom] = await Promise.all([
    ClassRoom.findOne({ name: student.class }).lean(),
    ClassRoom.findOne({ name: toClassName, status: "Active" }).lean(),
  ]);
  if (!toClassroom) {
    throw new EnrolmentError("Choose an active class to move the student to.");
  }
  if (toClassroom.section !== student.section) {
    throw new EnrolmentError(
      student.section === "Junior"
        ? "Junior students join the Senior school as a new admission. Use Admit to Senior after they graduate from Grade 9."
        : "Senior students cannot be moved to a Junior class.",
    );
  }

  const sameStream = isSameStream(fromClassroom, toClassroom);
  const academicYear = getFullAcademicYear(date);
  const records = sameStream
    ? await moveYearRecords(student._id, student.class, toClassroom.name, academicYear)
    : { movedResults: 0, keptInOldClass: 0 };

  const fromClassName = student.class;
  const isGradeChange = fromClassroom?.grade !== toClassroom.grade;
  await changeEnrolment(student, toClassroom.name, {
    startReason: isGradeChange ? "grade-change" : "class-change",
    date,
    performedBy,
    note,
  });
  student.class = toClassroom.name;
  await student.save();

  return {
    student,
    fromClass: fromClassName,
    toClass: toClassroom.name,
    isGradeChange,
    sameStream,
    academicYear,
    ...records,
  };
};

/** Marks a student as having left (Transferred) or graduated. */
export const markStudentLeft = async (
  student,
  status,
  { performedBy = null, date = new Date(), runId = null } = {},
) => {
  await closeEnrolment(student, {
    endReason: status === "Graduated" ? "graduation" : "left",
    endDate: date,
    performedBy,
    runId,
  });
  student.status = status;
  student.leftAt = date;
  student.accessExpiresAt = getAlumniAccessExpiry(date);
};

export const getClassHistory = async (studentId) => {
  const student = await StudentUser.findById(studentId);
  if (!student) throw new EnrolmentError("Student was not found.", 404);
  if (!INACTIVE_STUDENT_STATUSES.includes(student.status)) {
    await ensureCurrentEnrolment(student);
  }
  const history = await ClassEnrolment.find({ student: student._id })
    .sort({ startDate: 1, createdAt: 1 })
    .lean();
  return history.map((entry) => ({
    id: String(entry._id),
    className: entry.className,
    grade: entry.grade,
    section: entry.section,
    academicYear: entry.academicYear,
    startDate: entry.startDate,
    endDate: entry.endDate,
    isCurrent: entry.isCurrent,
    startReason: entry.startReason,
    endReason: entry.endReason,
    note: entry.note,
  }));
};
