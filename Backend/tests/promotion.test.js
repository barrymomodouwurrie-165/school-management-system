// Tests for class history, moving students between classes, end-of-year
// promotion, read-only access for graduates and Admit to Senior.
// Run with `npm test` from the Backend folder.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";

process.env.ACCESS_TOKEN_SECRET = "promotion-test-access-secret";
process.env.REFRESH_TOKEN_SECRET = "promotion-test-refresh-secret";
delete process.env.TRUST_PROXY;

const { default: app } = await import("../src/app.js");
const { startTestEnvironment, clearDatabase } = await import("./support.js");
const { generateAccessToken } = await import("../src/models/tokens.js");
const { default: AdminUser } = await import("../src/models/adminUser.js");
const { default: StudentUser } = await import("../src/models/studentUser.js");
const { default: ClassRoom } = await import("../src/models/classRoom.js");
const { default: StudentResult } = await import("../src/models/studentResult.js");
const { default: ClassEnrolment } = await import("../src/models/classEnrolment.js");
const { default: ActivityLog, ACTIVITY_ACTIONS } = await import(
  "../src/models/activityLog.js"
);
const { getFullAcademicYear } = await import("../src/services/enrolment.js");

let environment;
let adminToken;
let studentCounter = 0;

const request = (method, url, { body, token = adminToken } = {}) =>
  fetch(`${environment.baseUrl}${url}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

const createStudent = (className, section = "Junior", extra = {}) => {
  studentCounter += 1;
  const number = `2025${String(studentCounter).padStart(3, "0")}`;
  return StudentUser.create({
    student_id: number,
    username: number,
    password: "student-pass-123",
    first_name: "Sara",
    last_name: `Student ${number}`,
    date_of_birth: "2012-01-01",
    nationality: "Gambian",
    phone_number: "7654321",
    ethnicity: "Mandinka",
    religion: "Islam",
    previous_school: "Primary School",
    gender: "Female",
    section,
    class: className,
    enrollment_date: "2025-09-01",
    guardian_name: "Gina Guardian",
    guardian_phone: "7000000",
    guardian_address: "2 Home Road",
    ...extra,
  });
};

const createResult = (student, className, academicYear = getFullAcademicYear()) =>
  StudentResult.create({
    student: student._id,
    studentId: student.student_id,
    studentName: `${student.first_name} ${student.last_name}`,
    className,
    subject: "Physics",
    academicYear,
    evaluationPeriod: "First Term",
    testScore: 20,
    examScore: 50,
    total: 70,
    grade: "B",
    enteredBy: new mongoose.Types.ObjectId(),
  });

const studentEdit = (student, changes) => {
  const body = Object.fromEntries(
    [
      "first_name", "last_name", "date_of_birth", "nationality", "phone_number",
      "ethnicity", "religion", "previous_school", "gender", "section", "class",
      "enrollment_date", "guardian_name", "guardian_phone", "guardian_address",
      "status",
    ].map((field) => [field, student[field]]),
  );
  return request("PUT", `/api/users/students/${student._id}`, {
    body: { ...body, ...changes },
  });
};

const login = (username, password = "student-pass-123") =>
  request("POST", "/api/users/login", {
    token: null,
    body: { role: "student", username, password },
  });

const getPreview = async () => {
  const response = await request("GET", "/api/enrolment/promotion");
  assert.equal(response.status, 200);
  return response.json();
};

const decisionsFrom = (preview, overrides = {}) =>
  preview.classes.flatMap((group) =>
    group.students.map((student) => ({
      studentId: student.id,
      outcome: student.outcome,
      toClass: student.toClass,
      ...overrides[student.id],
    })),
  );

before(async () => {
  environment = await startTestEnvironment(app, "sms_promotion_test");
});

after(async () => {
  await environment?.stop();
});

beforeEach(async () => {
  await clearDatabase();
  await ClassEnrolment.syncIndexes();
  const admin = await AdminUser.create({
    fullName: "Ada Admin",
    username: "ada.admin",
    password: "admin-pass-123",
  });
  adminToken = generateAccessToken(admin);
  await ClassRoom.create([
    { name: "Grade 7A", grade: 7, section: "Junior", program: "A" },
    { name: "Grade 7B", grade: 7, section: "Junior", program: "B" },
    { name: "Grade 8A", grade: 8, section: "Junior", program: "A" },
    { name: "Grade 9A", grade: 9, section: "Junior", program: "A" },
    { name: "Science 1", grade: 10, section: "Senior", program: "Science", stream_number: 1 },
    { name: "Science 2", grade: 10, section: "Senior", program: "Science", stream_number: 2 },
    { name: "Arts 1", grade: 10, section: "Senior", program: "Arts", stream_number: 1 },
  ]);
});

describe("moving a student during the year", () => {
  test("results move with the student within the same stream", async () => {
    const student = await createStudent("Science 1", "Senior");
    await createResult(student, "Science 1");
    await createResult(student, "Science 1", "2024/2025");

    const response = await request("POST", `/api/enrolment/students/${student._id}/move`, {
      body: { className: "Science 2", note: "Timetable clash" },
    });
    const body = await response.json();
    assert.equal(response.status, 200, body.message);
    assert.equal(body.sameStream, true);
    assert.equal(body.movedResults, 1);

    const results = await StudentResult.find({ student: student._id }).lean();
    const byYear = Object.fromEntries(results.map((item) => [item.academicYear, item.className]));
    assert.equal(byYear[getFullAcademicYear()], "Science 2");
    assert.equal(byYear["2024/2025"], "Science 1", "earlier years stay where they were");
    assert.equal((await StudentUser.findById(student._id)).class, "Science 2");

    const history = await (
      await request("GET", `/api/enrolment/students/${student._id}/history`)
    ).json();
    assert.deepEqual(
      history.map((entry) => [entry.className, entry.startReason, entry.endReason, entry.isCurrent]),
      [
        ["Science 1", "admission", "class-change", false],
        ["Science 2", "class-change", null, true],
      ],
    );
    assert.equal(history[1].note, "Timetable clash");

    const log = await ActivityLog.findOne({ action: ACTIVITY_ACTIONS.MOVE_STUDENT }).lean();
    assert.deepEqual(log.details.changes.class, { from: "Science 1", to: "Science 2" });
  });

  test("Junior results move to any class in the same grade, but not to another grade", async () => {
    const student = await createStudent("Grade 7A");
    await createResult(student, "Grade 7A");

    const sameGrade = await request("POST", `/api/enrolment/students/${student._id}/move`, {
      body: { className: "Grade 7B" },
    });
    const sameGradeBody = await sameGrade.json();
    assert.equal(sameGrade.status, 200, sameGradeBody.message);
    assert.equal(sameGradeBody.sameStream, true);
    assert.equal(sameGradeBody.movedResults, 1);
    assert.equal((await StudentResult.findOne({ student: student._id })).className, "Grade 7B");

    const otherGrade = await request("POST", `/api/enrolment/students/${student._id}/move`, {
      body: { className: "Grade 8A" },
    });
    const otherGradeBody = await otherGrade.json();
    assert.equal(otherGradeBody.sameStream, false);
    assert.match(otherGradeBody.message, /grade changed/);
    assert.equal((await StudentResult.findOne({ student: student._id })).className, "Grade 7B");
  });

  test("results stay with the old class when the stream changes", async () => {
    const student = await createStudent("Science 1", "Senior");
    await createResult(student, "Science 1");

    const response = await request("POST", `/api/enrolment/students/${student._id}/move`, {
      body: { className: "Arts 1" },
    });
    const body = await response.json();
    assert.equal(response.status, 200, body.message);
    assert.equal(body.sameStream, false);
    assert.match(body.message, /stay with Science 1/);
    const result = await StudentResult.findOne({ student: student._id }).lean();
    assert.equal(result.className, "Science 1");
  });

  test("a grade change is recorded as one, and Junior students cannot join a Senior class", async () => {
    const student = await createStudent("Grade 7A");
    const gradeChange = await request("POST", `/api/enrolment/students/${student._id}/move`, {
      body: { className: "Grade 8A" },
    });
    assert.equal(gradeChange.status, 200);
    const current = await ClassEnrolment.findOne({ student: student._id, isCurrent: true }).lean();
    assert.equal(current.startReason, "grade-change");

    const toSenior = await request("POST", `/api/enrolment/students/${student._id}/move`, {
      body: { className: "Science 1" },
    });
    assert.equal(toSenior.status, 400);
    assert.match((await toSenior.json()).message, /Admit to Senior/);
  });

  test("the edit form no longer changes the class, and only admins can move students", async () => {
    const student = await createStudent("Grade 7A");
    const edit = await studentEdit(student, { class: "Grade 7B" });
    assert.equal(edit.status, 400);
    assert.match((await edit.json()).message, /Move student/);

    const studentToken = generateAccessToken(student);
    const move = await request("POST", `/api/enrolment/students/${student._id}/move`, {
      token: studentToken,
      body: { className: "Grade 7B" },
    });
    assert.equal(move.status, 403);
  });
});

describe("end-of-year promotion", () => {
  test("suggests promotion to the same stream and graduation from Grades 9 and 12", async () => {
    await createStudent("Grade 7A");
    await createStudent("Grade 9A");
    const preview = await getPreview();
    const byClass = Object.fromEntries(preview.classes.map((group) => [group.className, group]));

    assert.equal(byClass["Grade 7A"].students[0].outcome, "promote");
    assert.equal(byClass["Grade 7A"].students[0].toClass, "Grade 8A");
    assert.deepEqual(byClass["Grade 7A"].promoteOptions, ["Grade 8A"]);
    assert.equal(byClass["Grade 9A"].students[0].outcome, "graduate");
    assert.deepEqual(byClass["Grade 9A"].allowedOutcomes, ["graduate", "repeat", "leave"]);
  });

  test("applies the decisions, keeps the history, runs once and can be undone", async () => {
    const promoted = await createStudent("Grade 7A");
    const repeating = await createStudent("Grade 7A");
    const graduate = await createStudent("Grade 9A");
    const preview = await getPreview();
    const decisions = decisionsFrom(preview, {
      [String(repeating._id)]: { outcome: "repeat", toClass: "Grade 7B" },
    });

    if (preview.isLate) {
      const late = await request("POST", "/api/enrolment/promotion", { body: { decisions } });
      assert.equal(late.status, 409);
      assert.equal((await late.json()).code, "PROMOTION_LATE");
    }

    const response = await request("POST", "/api/enrolment/promotion", {
      body: { decisions, confirmLate: true },
    });
    const body = await response.json();
    assert.equal(response.status, 201, body.message);
    assert.deepEqual(body.summary, { promoted: 1, repeating: 1, graduated: 1, left: 0 });

    assert.equal((await StudentUser.findById(promoted._id)).class, "Grade 8A");
    assert.equal((await StudentUser.findById(repeating._id)).class, "Grade 7B");
    const graduated = await StudentUser.findById(graduate._id);
    assert.equal(graduated.status, "Graduated");
    assert.ok(graduated.accessExpiresAt > new Date(Date.now() + 300 * 24 * 60 * 60 * 1000));

    const promotedHistory = await ClassEnrolment.find({ student: promoted._id }).sort({ startDate: 1 }).lean();
    assert.deepEqual(
      promotedHistory.map((entry) => [entry.className, entry.startReason, entry.endReason]),
      [["Grade 7A", "admission", "promotion"], ["Grade 8A", "promotion", null]],
    );
    assert.equal(promotedHistory[1].academicYear, `${preview.fromStartYear + 1}/${preview.fromStartYear + 2}`);

    const again = await request("POST", "/api/enrolment/promotion", {
      body: { decisions, confirmLate: true },
    });
    assert.equal(again.status, 409);

    const runs = await (await request("GET", "/api/enrolment/promotion/runs")).json();
    assert.equal(runs.length, 1);
    assert.equal(runs[0].undoBlockedReason, null);
    const undo = await request("POST", `/api/enrolment/promotion/runs/${runs[0].id}/undo`);
    assert.equal(undo.status, 200);

    assert.equal((await StudentUser.findById(promoted._id)).class, "Grade 7A");
    assert.equal((await StudentUser.findById(repeating._id)).class, "Grade 7A");
    const restored = await StudentUser.findById(graduate._id);
    assert.equal(restored.status, "Active");
    assert.equal(restored.accessExpiresAt, null);
    const restoredHistory = await ClassEnrolment.find({ student: promoted._id }).lean();
    assert.equal(restoredHistory.length, 1);
    assert.equal(restoredHistory[0].isCurrent, true);
    assert.equal(restoredHistory[0].endReason, null);

    const actions = (await ActivityLog.find().lean()).map((entry) => entry.action);
    assert.ok(actions.includes(ACTIVITY_ACTIONS.PROMOTE_STUDENTS));
    assert.ok(actions.includes(ACTIVITY_ACTIONS.UNDO_PROMOTION));
  });

  test("rejects missing or invalid decisions", async () => {
    await createStudent("Grade 7A");
    const graduate = await createStudent("Grade 9A");
    const preview = await getPreview();

    const missing = await request("POST", "/api/enrolment/promotion", {
      body: { decisions: decisionsFrom(preview).slice(0, 1), confirmLate: true },
    });
    assert.equal(missing.status, 400);

    const promoteGrade9 = await request("POST", "/api/enrolment/promotion", {
      body: {
        decisions: decisionsFrom(preview, {
          [String(graduate._id)]: { outcome: "promote", toClass: "Science 1" },
        }),
        confirmLate: true,
      },
    });
    assert.equal(promoteGrade9.status, 400);
    assert.equal(await StudentUser.countDocuments({ status: "Graduated" }), 0);
  });

  test("cannot be undone once marks are entered for the new year", async () => {
    const student = await createStudent("Grade 7A");
    const preview = await getPreview();
    const response = await request("POST", "/api/enrolment/promotion", {
      body: { decisions: decisionsFrom(preview), confirmLate: true },
    });
    const { runId } = await response.json();
    await createResult(await StudentUser.findById(student._id), "Grade 8A");

    const undo = await request("POST", `/api/enrolment/promotion/runs/${runId}/undo`);
    assert.equal(undo.status, 409);
    assert.match((await undo.json()).message, /Marks have been entered/);
  });
});

describe("former students", () => {
  test("graduates have read-only access until it expires", async () => {
    const student = await createStudent("Grade 9A", "Junior", {
      status: "Graduated",
      leftAt: new Date(),
      accessExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    });

    const signIn = await login(student.username);
    const signInBody = await signIn.json();
    assert.equal(signIn.status, 200);
    assert.equal(signInBody.user.readOnly, true);
    const token = signInBody.accessToken;

    const profile = await request("GET", "/api/users/student/profile", { token });
    assert.equal(profile.status, 200);
    const write = await request("POST", "/api/communications/feedback", { token, body: {} });
    assert.equal(write.status, 403);
    assert.equal((await write.json()).code, "STUDENT_READ_ONLY");

    await StudentUser.updateOne(
      { _id: student._id },
      { $set: { accessExpiresAt: new Date(Date.now() - 1000) } },
    );
    const expired = await login(student.username);
    assert.equal(expired.status, 403);
    assert.equal((await expired.json()).code, "STUDENT_ACCESS_EXPIRED");
    const afterExpiry = await request("GET", "/api/users/student/profile", { token });
    assert.equal(afterExpiry.status, 200, "the profile stays reachable so the app can sign out");
    const other = await request("GET", "/api/academics/student/exams", { token });
    assert.equal(other.status, 403);
  });

  test("marking a student Transferred closes the history and starts the access period", async () => {
    const student = await createStudent("Grade 7A");
    const response = await studentEdit(student, { status: "Transferred" });
    assert.equal(response.status, 200);
    const updated = await StudentUser.findById(student._id);
    assert.ok(updated.accessExpiresAt > new Date());
    const history = await ClassEnrolment.find({ student: student._id }).lean();
    assert.equal(history.length, 1);
    assert.equal(history[0].endReason, "left");

    const graduated = await studentEdit(student, { status: "Graduated" });
    assert.equal(graduated.status, 400);

    const back = await studentEdit(student, { status: "Active" });
    assert.equal(back.status, 200);
    assert.equal((await StudentUser.findById(student._id)).accessExpiresAt, null);
    assert.equal(await ClassEnrolment.countDocuments({ student: student._id, isCurrent: true }), 1);
  });
});

describe("Admit to Senior", () => {
  test("creates a new Senior student from a Grade 9 graduate", async () => {
    const junior = await createStudent("Grade 9A", "Junior", {
      status: "Graduated",
      leftAt: new Date(),
      accessExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      guardian_email: "gina.guardian@example.test",
    });

    const response = await request("POST", `/api/enrolment/students/${junior._id}/admit-senior`, {
      body: { className: "Science 1" },
    });
    const body = await response.json();
    assert.equal(response.status, 201, body.message);
    assert.match(body.student.student_id, /^\d{4}\d{4}$/, "Senior IDs have 4 sequence digits");
    assert.notEqual(body.student.student_id, junior.student_id);
    assert.equal(body.credentials.password.length, 8);

    const senior = await StudentUser.findById(body.student.id).lean();
    assert.equal(senior.section, "Senior");
    assert.equal(senior.class, "Science 1");
    assert.equal(senior.first_name, junior.first_name);
    assert.equal(senior.guardian_email, "gina.guardian@example.test");
    assert.equal(String(senior.previousStudentRecord), String(junior._id));
    assert.equal(senior.mustChangePassword, true);
    const history = await ClassEnrolment.findOne({ student: senior._id }).lean();
    assert.equal(history.startReason, "senior-admission");

    const again = await request("POST", `/api/enrolment/students/${junior._id}/admit-senior`, {
      body: { className: "Science 1" },
    });
    assert.equal(again.status, 409);
  });

  test("only Grade 9 graduates can be admitted, to a Grade 10 class", async () => {
    const current = await createStudent("Grade 9A");
    const notGraduated = await request("POST", `/api/enrolment/students/${current._id}/admit-senior`, {
      body: { className: "Science 1" },
    });
    assert.equal(notGraduated.status, 409);

    const graduate = await createStudent("Grade 9A", "Junior", { status: "Graduated" });
    const juniorClass = await request("POST", `/api/enrolment/students/${graduate._id}/admit-senior`, {
      body: { className: "Grade 8A" },
    });
    assert.equal(juniorClass.status, 400);
  });
});
