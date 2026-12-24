// Builds student result reports. The student's own result page and the
// administrator's class results page both use this, so they always agree.
import ClassEnrolment from "../models/classEnrolment.js";
import ClassRoom from "../models/classRoom.js";
import PromotionRun from "../models/promotionRun.js";
import StudentResult from "../models/studentResult.js";
import StudentResultRemark from "../models/studentResultRemark.js";
import StudentUser, {
  INACTIVE_STUDENT_STATUSES,
} from "../models/studentUser.js";
import { getFullAcademicYear } from "./enrolment.js";

const JUNIOR_CORE_SUBJECTS = [
  "English Language",
  "Mathematics",
  "General Science",
  "Social and Environmental Studies",
  "French",
];

const GRADE_POINTS = { A: 5, B: 4, C: 3, D: 2, E: 1, F: 0 };
const SENIOR_REMARKS = {
  A: "Excellent",
  B: "Very good",
  C: "Good",
  D: "Satisfactory",
  E: "Pass",
  F: "Needs improvement",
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

export const calculateJuniorAggregate = (records) => {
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

const getAverageRemark = (averageMarks) => {
  if (averageMarks >= 80) return "Excellent";
  if (averageMarks >= 70) return "Very Good";
  if (averageMarks >= 60) return "Good";
  if (averageMarks >= 40) return "Pass";
  return "Fail";
};

const getGradePointAverage = (records) =>
  records.length === 0
    ? 0
    : Number(
        (
          records.reduce((sum, record) => sum + GRADE_POINTS[record.grade], 0) /
          records.length
        ).toFixed(2),
      );

const countSubjects = (records, isCredit, isPass) => {
  const counts = { credits: 0, passed: 0, failed: 0 };
  for (const record of records) {
    if (isCredit(record)) counts.credits += 1;
    else if (isPass(record)) counts.passed += 1;
    else counts.failed += 1;
  }
  return counts;
};

const getPublishingAdminName = (records) => {
  const admin = [...records]
    .sort(
      (first, second) =>
        new Date(second.publishedAt ?? 0) - new Date(first.publishedAt ?? 0),
    )
    .find((record) => record.publishedBy)?.publishedBy;
  return admin?.fullName?.trim() || admin?.username || "Admin name unavailable";
};

/**
 * One student's report for one term. Records with published === false are
 * flagged isDraft. cumulativeRecords are the results the CGPA covers
 * (Senior only).
 */
export const buildResultReport = ({
  student,
  section,
  className,
  academicYear,
  evaluationPeriod,
  records,
  cumulativeRecords = [],
  teacherRemark,
}) => {
  const averageMarks =
    records.length === 0
      ? 0
      : records.reduce((sum, record) => sum + record.total, 0) / records.length;
  const draftFlag = (record) =>
    record.published === false ? { isDraft: true } : {};
  const report = {
    student,
    publishingAdminName: getPublishingAdminName(records),
    className,
    section,
    academicYear,
    evaluationPeriod,
    averageMarks: Number(averageMarks.toFixed(2)),
    averageRemark: getAverageRemark(averageMarks),
    teacherRemark: teacherRemark?.trim() || "",
  };

  if (section === "Junior") {
    // Core subjects without a result count as F9.
    const displayRecords = [
      ...records,
      ...JUNIOR_CORE_SUBJECTS.filter(
        (subject) => !records.some((record) => record.subject === subject),
      ).map((subject) => ({ subject, total: 0, isMissing: true })),
    ].sort((first, second) => first.subject.localeCompare(second.subject));

    return {
      ...report,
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
          ...draftFlag(record),
        };
      }),
      subjectCounts: countSubjects(
        displayRecords,
        (record) => getJuniorGrade(record.total).aggregate <= 6,
        (record) => getJuniorGrade(record.total).aggregate <= 8,
      ),
      aggregate: calculateJuniorAggregate(records),
    };
  }

  return {
    ...report,
    subjects: records.map((record) => ({
      name: record.subject,
      testScore: record.testScore,
      examScore: record.examScore,
      total: record.total,
      grade: record.grade,
      gradePoint: GRADE_POINTS[record.grade],
      remark: SENIOR_REMARKS[record.grade],
      ...draftFlag(record),
    })),
    subjectCounts: countSubjects(
      records,
      (record) => ["A", "B", "C", "D"].includes(record.grade),
      (record) => record.grade === "E",
    ),
    gpa: getGradePointAverage(records),
    cgpa: getGradePointAverage(cumulativeRecords),
  };
};

/**
 * IDs of the students known to be in a class for a year, so those without
 * marks can be listed. After the end-of-year promotion students already
 * carry next year's class, so the promotion's record is used instead. For
 * other past years only students with results are known.
 */
const getClassRosterIds = async (className, academicYear) => {
  const run = await PromotionRun.findOne({
    fromStartYear: Number(academicYear.slice(0, 4)),
    isActive: true,
  })
    .select("decisions.student decisions.fromClass")
    .lean();
  if (run) {
    return run.decisions
      .filter((decision) => decision.fromClass === className)
      .map((decision) => String(decision.student));
  }
  if (academicYear !== getFullAcademicYear()) return [];

  const students = await StudentUser.find({
    class: className,
    status: { $nin: INACTIVE_STUDENT_STATUSES },
  })
    .select("_id")
    .lean();
  // Leave out anyone whose place in this class starts in a later year.
  const laterEnrolments = await ClassEnrolment.find({
    student: { $in: students.map((student) => student._id) },
    isCurrent: true,
    academicYear: { $gt: academicYear },
  })
    .select("student")
    .lean();
  const later = new Set(laterEnrolments.map((item) => String(item.student)));
  return students.map((student) => String(student._id)).filter((id) => !later.has(id));
};

const groupByStudent = (items) => {
  const groups = new Map();
  for (const item of items) {
    const id = String(item.student);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(item);
  }
  return groups;
};

/**
 * Every student's report for a class and term, in name order. A student
 * without results to show has report null. draftCount is the number of
 * unpublished results, counted even when publishedOnly leaves them out.
 */
export const getClassResultReports = async ({
  academicYear,
  className,
  evaluationPeriod,
  publishedOnly = false,
}) => {
  const selection = { academicYear, className, evaluationPeriod };
  const [storedRecords, remarks, classroom, rosterIds] = await Promise.all([
    StudentResult.find(selection)
      .select(
        "student studentId studentName subject testScore examScore total grade published publishedAt publishedBy",
      )
      .populate("publishedBy", "fullName username")
      .sort({ subject: 1 })
      .lean(),
    StudentResultRemark.find(selection).select("student remark").lean(),
    ClassRoom.findOne({ name: className }).select("section").lean(),
    getClassRosterIds(className, academicYear),
  ]);
  const recordsByStudent = groupByStudent(
    storedRecords.map((record) => ({
      ...record,
      published: record.published === true,
    })),
  );
  const studentIds = [...new Set([...rosterIds, ...recordsByStudent.keys()])];
  const [students, publishedRecords] = await Promise.all([
    StudentUser.find({ _id: { $in: studentIds } })
      .select("student_id first_name last_name section")
      .lean(),
    classroom?.section === "Junior"
      ? []
      : StudentResult.find({ student: { $in: studentIds }, published: true })
          .select("student grade")
          .lean(),
  ]);
  const studentsById = new Map(
    students.map((student) => [String(student._id), student]),
  );
  const publishedByStudent = groupByStudent(publishedRecords);
  const remarkByStudent = new Map(
    remarks.map((item) => [String(item.student), item.remark]),
  );

  const entries = studentIds.flatMap((id) => {
    const account = studentsById.get(id);
    const allRecords = recordsByStudent.get(id) ?? [];
    if (!account && !allRecords.length) return [];
    // Results keep the name and ID, in case the account no longer exists.
    const student = account
      ? {
          fullName: `${account.first_name} ${account.last_name}`,
          studentId: account.student_id,
        }
      : {
          fullName: allRecords[0].studentName,
          studentId: allRecords[0].studentId,
        };
    const drafts = allRecords.filter((record) => !record.published);
    const records = publishedOnly
      ? allRecords.filter((record) => record.published)
      : allRecords;

    return [
      {
        id,
        student,
        draftCount: drafts.length,
        report: records.length
          ? buildResultReport({
              student,
              section: classroom?.section ?? account?.section,
              ...selection,
              records,
              // Published results from every term, plus the drafts on show.
              cumulativeRecords: [
                ...(publishedByStudent.get(id) ?? []),
                ...(publishedOnly ? [] : drafts),
              ],
              teacherRemark: remarkByStudent.get(id),
            })
          : null,
      },
    ];
  });

  return {
    ...selection,
    publishedOnly,
    students: entries.sort((first, second) =>
      first.student.fullName.localeCompare(second.student.fullName),
    ),
  };
};
