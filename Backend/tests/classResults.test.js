// Tests for administrators viewing every student's results in a class.
// Run with `npm test` from the Backend folder.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";

process.env.ACCESS_TOKEN_SECRET = "class-results-test-access-secret";
process.env.REFRESH_TOKEN_SECRET = "class-results-test-refresh-secret";

const { default: app } = await import("../src/app.js");
const { startTestEnvironment, clearDatabase } = await import("./support.js");
const { generateAccessToken } = await import("../src/models/tokens.js");
const { default: AdminUser } = await import("../src/models/adminUser.js");
const { default: StudentUser } = await import("../src/models/studentUser.js");
const { default: ClassRoom } = await import("../src/models/classRoom.js");
const { default: StudentResult } = await import("../src/models/studentResult.js");
const { default: StudentResultRemark } = await import(
  "../src/models/studentResultRemark.js"
);
const { default: PromotionRun } = await import("../src/models/promotionRun.js");
const { getFullAcademicYear } = await import("../src/services/enrolment.js");

const YEAR = getFullAcademicYear();
const START_YEAR = Number(YEAR.slice(0, 4));
const LAST_YEAR = `${START_YEAR - 1}/${START_YEAR}`;
const TERM = "First Term";

let environment;
let admin;
let adminToken;

const get = (path, params, token) =>
  fetch(`${environment.baseUrl}/api/academics${path}?${new URLSearchParams(params)}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });

const getClass = async (className, extra = {}) => {
  const response = await get(
    "/results/admin/students",
    { academicYear: YEAR, evaluationPeriod: TERM, className, ...extra },
    adminToken,
  );
  assert.equal(response.status, 200);
  return response.json();
};

const getOwn = async (student, className) => {
  const response = await get(
    "/results/student",
    { academicYear: YEAR, evaluationPeriod: TERM, className },
    generateAccessToken(student),
  );
  assert.equal(response.status, 200);
  return response.json();
};

const createStudent = (number, first_name, className, section = "Junior", extra = {}) =>
  StudentUser.create({
    student_id: number,
    username: number,
    password: "student-pass-123",
    first_name,
    last_name: `Student ${number}`,
    date_of_birth: "2013-01-01",
    nationality: "Gambian",
    phone_number: "7654321",
    ethnicity: "Mandinka",
    religion: "Islam",
    previous_school: "Primary School",
    gender: "Female",
    section,
    class: className,
    enrollment_date: "2026-09-01",
    guardian_name: "Gina Guardian",
    guardian_phone: "7000000",
    guardian_address: "2 Home Road",
    ...extra,
  });

const addResult = (student, className, subject, total, grade, extra = {}) =>
  StudentResult.create({
    student: student._id,
    studentId: student.student_id,
    studentName: `${student.first_name} ${student.last_name}`,
    className,
    subject,
    academicYear: YEAR,
    evaluationPeriod: TERM,
    testScore: 20,
    examScore: total - 20,
    total,
    grade,
    published: true,
    publishedAt: new Date(),
    publishedBy: admin._id,
    enteredBy: new mongoose.Types.ObjectId(),
    ...extra,
  });

const DRAFT = { published: false, publishedAt: undefined, publishedBy: undefined };
const names = (result) => result.students.map((entry) => entry.student.fullName.split(" ")[0]);

before(async () => {
  environment = await startTestEnvironment(app, "sms_class_results_test");
});

after(async () => {
  await environment?.stop();
});

beforeEach(async () => {
  await clearDatabase();
  admin = await AdminUser.create({
    fullName: "Ada Admin",
    username: "ada.admin",
    password: "admin-pass-123",
  });
  adminToken = generateAccessToken(admin);
  await ClassRoom.create([
    { name: "Grade 7A", grade: 7, section: "Junior", program: "A" },
    { name: "Grade 8A", grade: 8, section: "Junior", program: "A" },
    { name: "Science 1", grade: 10, section: "Senior", program: "Science", stream_number: 1 },
  ]);
});

describe("administrator class results", () => {
  test("only administrators can view them, with a valid selection", async () => {
    const student = await createStudent("1", "Sara", "Grade 7A");
    const params = { academicYear: YEAR, evaluationPeriod: TERM, className: "Grade 7A" };
    const path = "/results/admin/students";
    assert.equal((await get(path, params)).status, 401);
    assert.equal((await get(path, params, generateAccessToken(student))).status, 403);
    for (const bad of [
      { academicYear: "2026" },
      { evaluationPeriod: "Fourth Term" },
      { className: " " },
      { publishedOnly: "maybe" },
    ]) {
      assert.equal((await get(path, { ...params, ...bad }, adminToken)).status, 400);
    }
  });

  test("published Junior and Senior reports match what the student sees", async () => {
    const junior = await createStudent("1", "Sara", "Grade 7A");
    await addResult(junior, "Grade 7A", "Mathematics", 72, "B");
    await addResult(junior, "Grade 7A", "Art", 45, "E");
    await StudentResultRemark.create({
      student: junior._id,
      className: "Grade 7A",
      academicYear: YEAR,
      evaluationPeriod: TERM,
      remark: "Works hard",
      enteredBy: new mongoose.Types.ObjectId(),
    });
    const senior = await createStudent("2", "Omar", "Science 1", "Senior");
    await addResult(senior, "Science 1", "Physics", 85, "A");
    await addResult(senior, "Science 1", "Biology", 30, "F");
    await addResult(senior, "Science 1", "Physics", 65, "C", { academicYear: LAST_YEAR });

    for (const [student, className] of [[junior, "Grade 7A"], [senior, "Science 1"]]) {
      const [entry] = (await getClass(className)).students;
      assert.equal(entry.draftCount, 0);
      assert.deepEqual(entry.report, await getOwn(student, className));
    }
    const juniorReport = await getOwn(junior, "Grade 7A");
    assert.equal(juniorReport.teacherRemark, "Works hard");
    assert.equal(juniorReport.publishingAdminName, "Ada Admin");
    assert.equal(juniorReport.averageMarks, 58.5);
    const seniorReport = await getOwn(senior, "Science 1");
    assert.equal(seniorReport.gpa, 2.5);
    assert.equal(seniorReport.cgpa, 2.67);
    assert.deepEqual(seniorReport.subjectCounts, { credits: 1, passed: 0, failed: 1 });
  });

  test("drafts are flagged for the admin and never sent to the student", async () => {
    const student = await createStudent("1", "Omar", "Science 1", "Senior");
    await addResult(student, "Science 1", "Physics", 85, "A");
    await addResult(student, "Science 1", "Biology", 30, "F", DRAFT);
    // A draft from another term is not on show, so it must not affect CGPA.
    await addResult(student, "Science 1", "Biology", 30, "F", {
      ...DRAFT,
      evaluationPeriod: "Second Term",
    });

    const [withDrafts] = (await getClass("Science 1")).students;
    assert.equal(withDrafts.draftCount, 1);
    assert.deepEqual(
      withDrafts.report.subjects.map((subject) => [subject.name, subject.isDraft === true]),
      [["Biology", true], ["Physics", false]],
    );
    assert.equal(withDrafts.report.gpa, 2.5);
    assert.equal(withDrafts.report.cgpa, 2.5);

    const own = await getOwn(student, "Science 1");
    assert.deepEqual(own.subjects.map((subject) => subject.name), ["Physics"]);
    const [published] = (await getClass("Science 1", { publishedOnly: "true" })).students;
    assert.equal(published.draftCount, 1);
    assert.deepEqual(published.report, own);
  });

  test("students are in name order, including those without results", async () => {
    const zed = await createStudent("1", "Zed", "Grade 7A");
    await createStudent("2", "Amy", "Grade 7A");
    await createStudent("3", "Left", "Grade 7A", "Junior", { status: "Transferred" });
    await createStudent("4", "Other", "Grade 8A");
    await addResult(zed, "Grade 7A", "Art", 50, "D", DRAFT);

    const result = await getClass("Grade 7A");
    assert.deepEqual(names(result), ["Amy", "Zed"]);
    assert.equal(result.students[0].report, null);
    const published = await getClass("Grade 7A", { publishedOnly: "true" });
    assert.equal(published.students[1].report, null);
    assert.equal(published.students[1].draftCount, 1);
  });

  test("past results stay under the old class, even for leavers and deleted accounts", async () => {
    const past = { academicYear: LAST_YEAR };
    const moved = await createStudent("1", "Moved", "Grade 8A");
    const graduated = await createStudent("2", "Gone", "Grade 7A", "Junior", { status: "Graduated" });
    const deleted = await createStudent("3", "Deleted", "Grade 7A");
    await createStudent("4", "New", "Grade 7A");
    for (const student of [moved, graduated, deleted]) {
      await addResult(student, "Grade 7A", "Art", 50, "D", past);
    }
    await StudentUser.deleteOne({ _id: deleted._id });

    assert.deepEqual(names(await getClass("Grade 7A", past)), ["Deleted", "Gone", "Moved"]);
  });

  test("after a promotion the class list comes from the promotion record", async () => {
    const promoted = await createStudent("1", "Promoted", "Grade 8A");
    await PromotionRun.create({
      fromStartYear: START_YEAR,
      status: "completed",
      createdBy: "Ada Admin",
      decisions: [
        { student: promoted._id, outcome: "promote", fromClass: "Grade 7A", toClass: "Grade 8A" },
      ],
    });
    assert.deepEqual(names(await getClass("Grade 7A")), ["Promoted"]);
    assert.deepEqual(names(await getClass("Grade 8A")), []);
  });
});
