// Tests for opening marks entry for selected grades only.
// Run with `npm test` from the Backend folder.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";

process.env.ACCESS_TOKEN_SECRET = "result-entry-grades-test-access-secret";
process.env.REFRESH_TOKEN_SECRET = "result-entry-grades-test-refresh-secret";
delete process.env.TRUST_PROXY;

const { default: app } = await import("../src/app.js");
const { startTestEnvironment, clearDatabase } = await import("./support.js");
const { generateAccessToken } = await import("../src/models/tokens.js");
const { default: AdminUser } = await import("../src/models/adminUser.js");
const { default: StaffUser } = await import("../src/models/staffUser.js");
const { default: StudentUser } = await import("../src/models/studentUser.js");
const { default: ClassRoom } = await import("../src/models/classRoom.js");
const { default: Subject } = await import("../src/models/subject.js");
const { default: Announcement } = await import("../src/models/announcement.js");
const { default: ActivityLog, ACTIVITY_ACTIONS } = await import(
  "../src/models/activityLog.js"
);
const { publishDueResultEntryAnnouncements } = await import(
  "../src/services/resultEntryNotifications.js"
);
const { default: ResultEntryWindow } = await import(
  "../src/models/resultEntryWindow.js"
);

const TERM = { academicYear: "2026/2027", evaluationPeriod: "First Term" };
const tomorrow = () => new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

let environment;
let adminToken;
let teacherToken;
let studentsByClass;

const request = (method, url, { body, token } = {}) =>
  fetch(`${environment.baseUrl}${url}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

const setEntryWindow = (body) =>
  request("PUT", "/api/academics/results/entry-window", {
    token: adminToken,
    body: { ...TERM, ...body },
  });

const getEntryWindow = (token = teacherToken) =>
  request(
    "GET",
    `/api/academics/results/entry-window?academicYear=${encodeURIComponent(TERM.academicYear)}&evaluationPeriod=${encodeURIComponent(TERM.evaluationPeriod)}`,
    { token },
  );

const saveMarks = (className) =>
  request("POST", "/api/academics/teacher/results", {
    token: teacherToken,
    body: {
      ...TERM,
      className,
      subject: "Test Algebra",
      entries: [
        { studentId: String(studentsByClass[className]._id), testScore: 20, examScore: 50 },
      ],
    },
  });

const createStudent = (number, className) =>
  StudentUser.create({
    student_id: number,
    username: number,
    password: "student-pass-123",
    first_name: "Sara",
    last_name: `Student ${number}`,
    date_of_birth: "2013-01-01",
    nationality: "Gambian",
    phone_number: "7654321",
    ethnicity: "Mandinka",
    religion: "Islam",
    previous_school: "Primary School",
    gender: "Female",
    section: "Junior",
    class: className,
    enrollment_date: "2026-09-01",
    guardian_name: "Gina Guardian",
    guardian_phone: "7000000",
    guardian_address: "2 Home Road",
  });

before(async () => {
  environment = await startTestEnvironment(app, "sms_result_entry_grades_test");
});

after(async () => {
  await environment?.stop();
});

beforeEach(async () => {
  await clearDatabase();
  const admin = await AdminUser.create({
    fullName: "Ada Admin",
    username: "ada.admin",
    password: "admin-pass-123",
  });
  adminToken = generateAccessToken(admin);
  await Subject.create({ name: "Test Algebra", section: "Junior", programs: ["A"] });
  await ClassRoom.create({ name: "Grade 7A", grade: 7, section: "Junior", program: "A" });
  await ClassRoom.create({ name: "Grade 9A", grade: 9, section: "Junior", program: "A" });
  const teacher = await StaffUser.create({
    first_name: "Tom",
    last_name: "Teacher",
    gender: "Male",
    nationality: "Gambian",
    phone_number: "1234567",
    email: "tom.teacher@example.test",
    address: "1 School Road",
    marital_status: "Single",
    staff_id: "bk-test001",
    qualification: "BSc",
    subject_taught: "Test Algebra",
    department: "Mathematics",
    section: "Junior",
    employment_type: "Full-time",
    start_date: "2024-09-01",
    username: "tom.teacher",
    password: "teacher-pass-123",
    staff_position: "Teacher",
    assigned_classes: ["Grade 7A", "Grade 9A"],
    class_subject_assignments: [
      { className: "Grade 7A", subjects: ["Test Algebra"] },
      { className: "Grade 9A", subjects: ["Test Algebra"] },
    ],
  });
  teacherToken = generateAccessToken(teacher);
  studentsByClass = {
    "Grade 7A": await createStudent("260001", "Grade 7A"),
    "Grade 9A": await createStudent("260002", "Grade 9A"),
  };
});

describe("marks entry for selected grades", () => {
  test("opening for one grade lets teachers enter marks only for that grade", async () => {
    const response = await setEntryWindow({
      isOpen: true,
      deadlineAt: tomorrow(),
      grades: [9],
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.window.grades, [9]);
    assert.match(body.message, /Grade 9/);

    const window = await (await getEntryWindow()).json();
    assert.equal(window.isOpen, true);
    assert.deepEqual(window.grades, [9]);

    assert.equal((await saveMarks("Grade 9A")).status, 200);
    const blocked = await saveMarks("Grade 7A");
    assert.equal(blocked.status, 403);
    assert.match((await blocked.json()).message, /open only for Grade 9/);
  });

  test("no grades, or omitting grades, opens entry for the whole school", async () => {
    await setEntryWindow({ isOpen: true, deadlineAt: tomorrow(), grades: [] });
    assert.equal((await saveMarks("Grade 7A")).status, 200);
    assert.equal((await saveMarks("Grade 9A")).status, 200);

    await setEntryWindow({ isOpen: true, deadlineAt: tomorrow(), grades: [9] });
    await setEntryWindow({ isOpen: true, deadlineAt: tomorrow() });
    const window = await (await getEntryWindow()).json();
    assert.deepEqual(window.grades, []);
  });

  test("several grades can be chosen and are stored in order without duplicates", async () => {
    const response = await setEntryWindow({
      isOpen: true,
      deadlineAt: tomorrow(),
      grades: [12, 9, 9, 7],
    });
    assert.deepEqual((await response.json()).window.grades, [7, 9, 12]);
  });

  test("invalid grades are rejected", async () => {
    for (const grades of [[6], [13], ["9"], [9.5], "9"]) {
      const response = await setEntryWindow({
        isOpen: true,
        deadlineAt: tomorrow(),
        grades,
      });
      assert.equal(response.status, 400, JSON.stringify(grades));
    }
  });

  test("staff announcements and the activity log name the chosen grades", async () => {
    await setEntryWindow({ isOpen: true, deadlineAt: tomorrow(), grades: [9, 12] });
    const announcement = await Announcement.findOne().sort({ createdAt: -1 }).lean();
    assert.match(announcement.content, /\(Grades 9 and 12 only\)/);

    // Wait for the fire-and-forget log entry.
    let log;
    for (let attempt = 0; attempt < 60 && !log; attempt += 1) {
      log = await ActivityLog.findOne({
        action: ACTIVITY_ACTIONS.UPDATE_RESULT_ENTRY_WINDOW,
      }).lean();
      if (!log) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.equal(log.details.from.grades, "all grades");
    assert.equal(log.details.to.grades, "Grades 9 and 12");

    await ResultEntryWindow.updateOne({}, { deadlineAt: new Date(Date.now() - 1000) });
    await publishDueResultEntryAnnouncements();
    const deadline = await Announcement.findOne({ subject: /deadline reached/ }).lean();
    assert.ok(deadline, "the deadline announcement is sent");
    assert.match(deadline.content, /\(Grades 9 and 12 only\)/);
    const closedWindow = await ResultEntryWindow.findOne().lean();
    assert.equal(closedWindow.isOpen, false, "the window is closed at the deadline");
  });

  test("teacher classes include their grade", async () => {
    const classes = await (
      await request("GET", "/api/academics/teacher/classes", { token: teacherToken })
    ).json();
    assert.deepEqual(
      classes.map((classroom) => [classroom.name, classroom.grade]),
      [
        ["Grade 7A", 7],
        ["Grade 9A", 9],
      ],
    );
  });
});
