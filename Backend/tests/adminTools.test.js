// Tests for student temporary passwords, guardian password resets and the
// System Status endpoint. Run with `npm test` from the Backend folder.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";

process.env.ACCESS_TOKEN_SECRET = "admin-tools-test-access-secret";
process.env.REFRESH_TOKEN_SECRET = "admin-tools-test-refresh-secret";
delete process.env.TRUST_PROXY;

const { default: app } = await import("../src/app.js");
const { startTestEnvironment, clearDatabase } = await import("./support.js");
const { default: ActivityLog, ACTIVITY_ACTIONS } = await import(
  "../src/models/activityLog.js"
);
const { generateAccessToken } = await import("../src/models/tokens.js");
const { default: AdminUser } = await import("../src/models/adminUser.js");
const { default: StaffUser } = await import("../src/models/staffUser.js");
const { default: StudentUser } = await import("../src/models/studentUser.js");
const { default: GuardianUser } = await import("../src/models/guardianUser.js");
const { recordError } = await import("../src/services/errorMonitor.js");

const TEMPORARY_PASSWORD_PATTERN =
  /^[ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789]{8}$/;

let environment;
let adminToken;

const request = (method, url, { body, token } = {}) =>
  fetch(`${environment.baseUrl}${url}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

const login = (role, username, password) =>
  request("POST", "/api/users/login", { body: { role, username, password } });

const waitForLog = async (filter, timeoutMs = 3_000) => {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const log = await ActivityLog.findOne(filter).sort({ createdAt: -1 }).lean();
    if (log || Date.now() > deadline) return log;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

const registerStudent = async (overrides = {}) => {
  const response = await request("POST", "/api/users/students/register", {
    token: adminToken,
    body: {
      section: "Junior",
      first_name: "Sara",
      last_name: "Student",
      date_of_birth: "2012-01-01",
      nationality: "Gambian",
      phone_number: "1234567",
      ethnicity: "Fula",
      religion: "Islam",
      previous_school: "Primary School",
      gender: "Female",
      class: "Grade 7A",
      enrollment_date: "2026-09-01",
      guardian_name: "Grace Guardian",
      guardian_phone: "7654321",
      guardian_email: "grace.guardian@example.test",
      guardian_address: "2 Home Street",
      ...overrides,
    },
  });
  assert.equal(response.status, 201);
  return response.json();
};

before(async () => {
  environment = await startTestEnvironment(app, "sms_admin_tools_test");
  await ActivityLog.init();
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
});

describe("new student temporary passwords", () => {
  test("registration gives a random 8-character password that must be changed", async () => {
    const result = await registerStudent();
    const { username, password } = result.credentials;

    assert.match(password, TEMPORARY_PASSWORD_PATTERN);
    assert.ok(!password.includes(username), "password must not contain the username");

    const student = await StudentUser.findOne({ username }).lean();
    assert.equal(student.mustChangePassword, true);

    // The old guessable pattern no longer works.
    assert.equal((await login("student", username, `${username}js`)).status, 401);

    const loginResponse = await login("student", username, password);
    assert.equal(loginResponse.status, 200);
    const session = await loginResponse.json();
    assert.equal(session.user.mustChangePassword, true);

    // Until the password is changed, the rest of the portal is blocked.
    const blocked = await request("GET", "/api/users/student/classmates", {
      token: session.accessToken,
    });
    assert.equal(blocked.status, 403);
    assert.equal((await blocked.json()).code, "PASSWORD_CHANGE_REQUIRED");

    const change = await request("POST", "/api/users/student/change-password", {
      token: session.accessToken,
      body: { currentPassword: password, newPassword: "my-new-password-1" },
    });
    assert.equal(change.status, 200);

    const allowed = await request("GET", "/api/users/student/classmates", {
      token: session.accessToken,
    });
    assert.equal(allowed.status, 200);
  });

  test("each student gets a different password", async () => {
    const first = await registerStudent();
    const second = await registerStudent({
      first_name: "Sam",
      guardian_email: "other.guardian@example.test",
    });
    assert.notEqual(first.credentials.password, second.credentials.password);
  });

  test("students still need at least 9 characters for their own password", async () => {
    const { credentials } = await registerStudent();
    const session = await (
      await login("student", credentials.username, credentials.password)
    ).json();
    const change = await request("POST", "/api/users/student/change-password", {
      token: session.accessToken,
      body: { currentPassword: credentials.password, newPassword: "short123" },
    });
    assert.equal(change.status, 400);
  });
});

describe("guardian password reset", () => {
  test("an admin reset issues a new temporary password and signs the guardian out", async () => {
    const result = await registerStudent();
    const oldPassword = result.guardianAccess.temporaryPassword;
    const guardianUsername = result.guardianAccess.username;
    await GuardianUser.updateOne(
      { username: guardianUsername },
      { mustChangePassword: false, refreshTokenHash: "old-session-hash" },
    );

    const response = await request(
      "POST",
      `/api/users/students/${result.student.id}/guardian-password-reset`,
      { token: adminToken },
    );
    assert.equal(response.status, 200);
    const { guardianReset } = await response.json();
    assert.equal(guardianReset.username, guardianUsername);
    assert.ok(guardianReset.temporaryPassword.length >= 10);

    const guardian = await GuardianUser.findOne({ username: guardianUsername })
      .select("+refreshTokenHash")
      .lean();
    assert.equal(guardian.mustChangePassword, true);
    assert.equal(guardian.refreshTokenHash, null);

    assert.equal((await login("guardian", guardianUsername, oldPassword)).status, 401);
    assert.equal(
      (await login("guardian", guardianUsername, guardianReset.temporaryPassword))
        .status,
      200,
    );

    const log = await waitForLog({
      action: ACTIVITY_ACTIONS.RESET_PASSWORD,
      "details.targetType": "guardian",
    });
    assert.ok(log, "the reset is recorded in the activity log");
    assert.ok(
      !JSON.stringify(log.details).includes(guardianReset.temporaryPassword),
      "the activity log never stores the password",
    );
  });

  test("only admins can reset guardian passwords", async () => {
    const result = await registerStudent();
    const url = `/api/users/students/${result.student.id}/guardian-password-reset`;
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
      subject_taught: "Mathematics",
      department: "Mathematics",
      section: "Junior",
      employment_type: "Full-time",
      start_date: "2024-09-01",
      username: "tom.teacher",
      password: "teacher-pass-123",
      staff_position: "Teacher",
    });

    assert.equal((await request("POST", url)).status, 401);
    assert.equal(
      (await request("POST", url, { token: generateAccessToken(teacher) })).status,
      403,
    );
  });

  test("a student without a guardian account gets a clear 404", async () => {
    const result = await registerStudent();
    await GuardianUser.deleteMany({});
    const response = await request(
      "POST",
      `/api/users/students/${result.student.id}/guardian-password-reset`,
      { token: adminToken },
    );
    assert.equal(response.status, 404);
    assert.match((await response.json()).message, /Provision guardian access/);
  });
});

describe("system status", () => {
  test("admins see server, database, sign-in and error information", async () => {
    await registerStudent();
    await login("admin", "ada.admin", "wrong-password");
    await waitForLog({ action: ACTIVITY_ACTIONS.LOGIN_FAILED });
    recordError("Test failure:", new Error("something broke"));

    const response = await request("GET", "/api/admin/system-status", {
      token: adminToken,
    });
    assert.equal(response.status, 200);
    const status = await response.json();

    assert.equal(status.server.status, "running");
    assert.equal(status.database.status, "connected");
    assert.equal(typeof status.database.latencyMs, "number");
    assert.equal(status.security.failedLoginsLastDay, 1);
    assert.equal(status.security.recentFailedLogins[0].identifier, "ada.admin");
    assert.equal(status.accounts.studentsAwaitingPasswordChange, 1);
    assert.equal(status.accounts.guardiansAwaitingPasswordChange, 1);
    assert.equal(status.recentErrors[0].message, "Test failure: something broke");
    assert.ok(
      !JSON.stringify(status).includes(process.env.ACCESS_TOKEN_SECRET),
      "no secrets in the response",
    );
  });

  test("non-admins cannot see system status", async () => {
    const { credentials } = await registerStudent();
    const session = await (
      await login("student", credentials.username, credentials.password)
    ).json();

    assert.equal((await request("GET", "/api/admin/system-status")).status, 401);
    // Students with a temporary password are blocked earlier by the
    // password-change gate, which also returns 403.
    assert.equal(
      (
        await request("GET", "/api/admin/system-status", {
          token: session.accessToken,
        })
      ).status,
      403,
    );
  });

  test("the endpoint is read-only", async () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const response = await request(method, "/api/admin/system-status", {
        token: adminToken,
      });
      assert.equal(response.status, 404, `${method} must not be handled`);
    }
  });
});
