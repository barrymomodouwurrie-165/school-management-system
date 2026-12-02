// Activity log tests. Run with `npm test` from the Backend folder.
//
// The tests never touch the database in MONGO_URI. They use TEST_MONGO_URI
// when it is set; otherwise they start a throwaway local `mongod` (found via
// MONGOD_PATH, the PATH, or the default Windows install folder) on a free
// port with a temporary data directory that is deleted afterwards.
import { after, before, beforeEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

process.env.ACCESS_TOKEN_SECRET = "activity-log-test-access-secret";
process.env.REFRESH_TOKEN_SECRET = "activity-log-test-refresh-secret";
process.env.LOG_RETENTION_DAYS = "30";
delete process.env.TRUST_PROXY;

const { default: mongoose } = await import("mongoose");
const { default: app } = await import("../src/app.js");
const {
  default: ActivityLog,
  ACTIVITY_ACTIONS,
  syncActivityLogRetention,
} = await import("../src/models/activityLog.js");
const { sanitizeDetails } = await import("../src/services/activityLog.js");
const { generateAccessToken } = await import("../src/models/tokens.js");
const { default: AdminUser } = await import("../src/models/adminUser.js");
const { default: StaffUser } = await import("../src/models/staffUser.js");
const { default: StudentUser } = await import("../src/models/studentUser.js");
const { default: ClassRoom } = await import("../src/models/classRoom.js");
const { default: Subject } = await import("../src/models/subject.js");
const { default: ResultEntryWindow } = await import(
  "../src/models/resultEntryWindow.js"
);

const USER_AGENT = "activity-log-test-agent";
const ADMIN_PASSWORD = "admin-pass-123";

let mongodProcess;
let mongodDataDir;
let server;
let baseUrl;

const getFreePort = () =>
  new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

const findMongod = () => {
  if (process.env.MONGOD_PATH) return process.env.MONGOD_PATH;
  const lookup = spawnSync(process.platform === "win32" ? "where" : "which", [
    "mongod",
  ]);
  if (lookup.status === 0) {
    return lookup.stdout.toString().split(/\r?\n/)[0].trim();
  }
  const windowsRoot = "C:/Program Files/MongoDB/Server";
  if (fs.existsSync(windowsRoot)) {
    const versions = fs.readdirSync(windowsRoot).sort().reverse();
    for (const version of versions) {
      const candidate = path.join(windowsRoot, version, "bin", "mongod.exe");
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
};

const startTestDatabase = async () => {
  if (process.env.TEST_MONGO_URI) return process.env.TEST_MONGO_URI;

  const mongodPath = findMongod();
  if (!mongodPath) {
    throw new Error(
      "No MongoDB server found for tests. Set TEST_MONGO_URI or MONGOD_PATH.",
    );
  }
  const port = await getFreePort();
  mongodDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "sms-activity-log-"));
  mongodProcess = spawn(
    mongodPath,
    ["--dbpath", mongodDataDir, "--port", String(port), "--bind_ip", "127.0.0.1"],
    { stdio: "ignore" },
  );
  return `mongodb://127.0.0.1:${port}/sms_activity_log_test`;
};

const connectWithRetry = async (uri) => {
  const deadline = Date.now() + 30_000;
  for (;;) {
    try {
      await mongoose.connect(uri, { serverSelectionTimeoutMS: 1_000 });
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
};

// Logging is fire-and-forget, so wait briefly for the entry to appear.
const waitForLog = async (filter, timeoutMs = 3_000) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const log = await ActivityLog.findOne(filter).sort({ createdAt: -1 }).lean();
    if (log || Date.now() > deadline) return log;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

const request = (method, url, { body, token } = {}) =>
  fetch(`${baseUrl}${url}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "User-Agent": USER_AGENT,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

const createAdmin = (overrides = {}) =>
  AdminUser.create({
    fullName: "Ada Admin",
    username: "ada.admin",
    password: ADMIN_PASSWORD,
    ...overrides,
  });

const createTeacher = (overrides = {}) =>
  StaffUser.create({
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
    ...overrides,
  });

before(async () => {
  await connectWithRetry(await startTestDatabase());
  await mongoose.connection.db.dropDatabase();
  await ActivityLog.init();
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server?.close(resolve));
  if (mongoose.connection.readyState === 1) {
    await mongoose.connection.db.dropDatabase();
    if (mongodProcess) {
      await mongoose.connection.db
        .admin()
        .command({ shutdown: 1 })
        .catch(() => {});
    }
    await mongoose.disconnect();
  }
  if (mongodProcess) {
    if (mongodProcess.exitCode === null) {
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          mongodProcess.kill();
          resolve();
        }, 5_000);
        mongodProcess.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    fs.rmSync(mongodDataDir, { recursive: true, force: true });
  }
});

beforeEach(async () => {
  mock.restoreAll();
  const collections = await mongoose.connection.db.collections();
  await Promise.all(collections.map((collection) => collection.deleteMany({})));
});

describe("authentication logging", () => {
  test("a successful login creates a LOGIN log", async () => {
    const admin = await createAdmin();

    const response = await request("POST", "/api/users/login", {
      body: { role: "admin", username: "ada.admin", password: ADMIN_PASSWORD },
    });
    assert.equal(response.status, 200);

    const log = await waitForLog({ action: ACTIVITY_ACTIONS.LOGIN });
    assert.ok(log, "expected a LOGIN log entry");
    assert.equal(String(log.user), String(admin._id));
    assert.equal(log.userModel, "AdminUser");
    assert.equal(log.role, "admin");
    assert.equal(log.userAgent, USER_AGENT);
    assert.ok(log.ipAddress, "expected the IP address to be recorded");
    assert.ok(!JSON.stringify(log).includes(ADMIN_PASSWORD));
  });

  test("a failed login creates LOGIN_FAILED without a user or password", async () => {
    await createAdmin();

    const response = await request("POST", "/api/users/login", {
      body: { role: "admin", username: "ada.admin", password: "wrong-password" },
    });
    assert.equal(response.status, 401);

    const log = await waitForLog({ action: ACTIVITY_ACTIONS.LOGIN_FAILED });
    assert.ok(log, "expected a LOGIN_FAILED log entry");
    assert.equal(log.user, null);
    assert.equal(log.details.attemptedIdentifier, "ada.admin");
    assert.equal(log.details.reason, "incorrect_password");
    assert.ok(!JSON.stringify(log).includes("wrong-password"));
  });

  test("a login for an unknown account is logged as LOGIN_FAILED", async () => {
    const response = await request("POST", "/api/users/login", {
      body: { role: "teacher", username: "nobody@example.test", password: "x" },
    });
    assert.equal(response.status, 401);

    const log = await waitForLog({ action: ACTIVITY_ACTIONS.LOGIN_FAILED });
    assert.equal(log.user, null);
    assert.equal(log.details.attemptedIdentifier, "nobody@example.test");
    assert.equal(log.details.reason, "unknown_account");
  });
});

describe("grade logging", () => {
  test("a grade update logs the old and new scores", async () => {
    const admin = await createAdmin();
    await Subject.create({
      name: "Test Algebra",
      section: "Junior",
      programs: ["A"],
    });
    await ClassRoom.create({
      name: "Grade 7A",
      grade: 7,
      section: "Junior",
      program: "A",
    });
    const teacher = await createTeacher({
      assigned_classes: ["Grade 7A"],
      class_subject_assignments: [
        { className: "Grade 7A", subjects: ["Test Algebra"] },
      ],
    });
    const student = await StudentUser.create({
      student_id: "260001",
      username: "260001",
      password: "student-pass-123",
      first_name: "Sara",
      last_name: "Student",
      date_of_birth: "2013-01-01",
      nationality: "Gambian",
      phone_number: "7654321",
      ethnicity: "Mandinka",
      religion: "Islam",
      previous_school: "Primary School",
      gender: "Female",
      section: "Junior",
      class: "Grade 7A",
      enrollment_date: "2026-09-01",
      guardian_name: "Gina Guardian",
      guardian_phone: "7000000",
      guardian_address: "2 Home Road",
    });
    await ResultEntryWindow.create({
      academicYear: "2026/2027",
      evaluationPeriod: "First Term",
      isOpen: true,
      deadlineAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      updatedBy: admin._id,
    });
    const token = generateAccessToken(teacher);
    const saveScores = (testScore, examScore) =>
      request("POST", "/api/academics/teacher/results", {
        token,
        body: {
          className: "Grade 7A",
          subject: "Test Algebra",
          academicYear: "2026/2027",
          evaluationPeriod: "First Term",
          entries: [{ studentId: String(student._id), testScore, examScore }],
        },
      });

    assert.equal((await saveScores(20, 50)).status, 200);
    const firstLog = await waitForLog({ action: ACTIVITY_ACTIONS.UPDATE_GRADE });
    assert.equal(firstLog.details.changes[0].oldScore, null);

    assert.equal((await saveScores(25, 60)).status, 200);
    const secondLog = await waitForLog({
      action: ACTIVITY_ACTIONS.UPDATE_GRADE,
      _id: { $ne: firstLog._id },
    });
    assert.ok(secondLog, "expected a second UPDATE_GRADE log");
    assert.equal(String(secondLog.user), String(teacher._id));
    assert.equal(secondLog.role, "teacher");
    assert.equal(secondLog.details.subject, "Test Algebra");
    assert.equal(secondLog.details.term, "First Term");
    assert.equal(secondLog.details.academicYear, "2026/2027");

    const [change] = secondLog.details.changes;
    assert.equal(change.studentId, String(student._id));
    assert.deepEqual(change.oldScore, {
      testScore: 20,
      examScore: 50,
      total: 70,
      grade: "B",
    });
    assert.deepEqual(change.newScore, {
      testScore: 25,
      examScore: 60,
      total: 85,
      grade: "A",
    });

    // Saving identical scores again changes nothing, so nothing is logged.
    assert.equal((await saveScores(25, 60)).status, 200);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(
      await ActivityLog.countDocuments({ action: ACTIVITY_ACTIONS.UPDATE_GRADE }),
      2,
    );
  });
});

describe("admin activity log endpoints", () => {
  test("non-admins get 403 and anonymous requests get 401", async () => {
    const teacher = await createTeacher();
    const teacherToken = generateAccessToken(teacher);

    for (const url of [
      "/api/admin/activity-logs",
      `/api/admin/activity-logs/user/${teacher._id}`,
    ]) {
      const forbidden = await request("GET", url, { token: teacherToken });
      assert.equal(forbidden.status, 403, url);
      const anonymous = await request("GET", url);
      assert.equal(anonymous.status, 401, url);
    }
  });

  test("admins can list, filter and page logs, newest first, with user details", async () => {
    const admin = await createAdmin();
    const teacher = await createTeacher();
    const adminToken = generateAccessToken(admin);
    const now = Date.now();
    await ActivityLog.create([
      {
        user: teacher._id,
        userModel: "StaffUser",
        role: "teacher",
        action: ACTIVITY_ACTIONS.LOGIN,
        createdAt: new Date(now - 3_000),
      },
      {
        user: teacher._id,
        userModel: "StaffUser",
        role: "teacher",
        action: ACTIVITY_ACTIONS.UPDATE_GRADE,
        details: { subject: "Test Algebra" },
        createdAt: new Date(now - 2_000),
      },
      {
        user: admin._id,
        userModel: "AdminUser",
        role: "admin",
        action: ACTIVITY_ACTIONS.LOGIN,
        createdAt: new Date(now - 1_000),
      },
    ]);

    const all = await request("GET", "/api/admin/activity-logs", {
      token: adminToken,
    });
    assert.equal(all.status, 200);
    const allBody = await all.json();
    assert.equal(allBody.pagination.total, 3);
    assert.equal(allBody.pagination.limit, 50);
    assert.deepEqual(
      allBody.logs.map((log) => log.action),
      ["LOGIN", "UPDATE_GRADE", "LOGIN"],
    );
    assert.deepEqual(allBody.logs[1].user, {
      id: String(teacher._id),
      name: "Tom Teacher",
      username: "tom.teacher",
      email: "tom.teacher@example.test",
      role: "teacher",
    });

    const filtered = await request(
      "GET",
      `/api/admin/activity-logs?userId=${teacher._id}&action=LOGIN`,
      { token: adminToken },
    );
    const filteredBody = await filtered.json();
    assert.equal(filteredBody.pagination.total, 1);
    assert.equal(filteredBody.logs[0].action, "LOGIN");

    const paged = await request("GET", "/api/admin/activity-logs?limit=1&page=2", {
      token: adminToken,
    });
    const pagedBody = await paged.json();
    assert.equal(pagedBody.logs.length, 1);
    assert.equal(pagedBody.logs[0].action, "UPDATE_GRADE");
    assert.equal(pagedBody.pagination.totalPages, 3);

    const history = await request(
      "GET",
      `/api/admin/activity-logs/user/${teacher._id}`,
      { token: adminToken },
    );
    const historyBody = await history.json();
    assert.equal(historyBody.pagination.total, 2);
    assert.ok(
      historyBody.logs.every((log) => log.user.id === String(teacher._id)),
    );

    const future = new Date(now + 60_000).toISOString();
    const dated = await request(
      "GET",
      `/api/admin/activity-logs?startDate=${future}`,
      { token: adminToken },
    );
    assert.equal((await dated.json()).pagination.total, 0);

    const invalid = await request("GET", "/api/admin/activity-logs?action=HACK", {
      token: adminToken,
    });
    assert.equal(invalid.status, 400);
  });

  test("there are no endpoints that modify or delete logs", async () => {
    const admin = await createAdmin();
    const adminToken = generateAccessToken(admin);
    const log = await ActivityLog.create({
      user: admin._id,
      userModel: "AdminUser",
      role: "admin",
      action: ACTIVITY_ACTIONS.LOGIN,
    });

    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      for (const url of [
        "/api/admin/activity-logs",
        `/api/admin/activity-logs/${log._id}`,
      ]) {
        const response = await request(method, url, {
          token: adminToken,
          body: {},
        });
        assert.equal(response.status, 404, `${method} ${url}`);
      }
    }
    assert.equal(await ActivityLog.countDocuments(), 1);
  });
});

describe("logging resilience and safety", () => {
  test("a logging failure does not break the main request", async () => {
    await createAdmin();
    mock.method(ActivityLog, "create", async () => {
      throw new Error("simulated database outage");
    });
    const consoleError = mock.method(console, "error", () => {});

    const response = await request("POST", "/api/users/login", {
      body: { role: "admin", username: "ada.admin", password: ADMIN_PASSWORD },
    });
    assert.equal(response.status, 200);
    assert.ok((await response.json()).accessToken);

    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(
      consoleError.mock.calls.some((call) =>
        String(call.arguments[0]).includes("Activity log write failed"),
      ),
      "expected the logging error to be written to the console",
    );
  });

  test("secrets are stripped from log details", () => {
    const sanitized = sanitizeDetails({
      password: "p",
      newPassword: "p",
      temporaryPassword: "p",
      accessToken: "t",
      refreshTokenHash: "h",
      credentials: { username: "u", password: "p" },
      nested: { apiKey: "k", keep: "yes" },
      list: [{ secret: "s", value: 1 }],
      studentId: "260001",
    });
    assert.deepEqual(sanitized, {
      nested: { keep: "yes" },
      list: [{ value: 1 }],
      studentId: "260001",
    });
  });
});

describe("retention", () => {
  test("a TTL index uses LOG_RETENTION_DAYS and is updated when it changes", async () => {
    const findTtl = async () =>
      (await ActivityLog.collection.indexes()).find(
        (index) => index.name === "createdAt_ttl",
      );

    assert.equal((await findTtl()).expireAfterSeconds, 30 * 24 * 60 * 60);

    process.env.LOG_RETENTION_DAYS = "90";
    try {
      await syncActivityLogRetention();
      assert.equal((await findTtl()).expireAfterSeconds, 90 * 24 * 60 * 60);
    } finally {
      process.env.LOG_RETENTION_DAYS = "30";
      await syncActivityLogRetention();
    }
  });
});
