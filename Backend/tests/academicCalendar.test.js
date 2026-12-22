// Tests for admin-managed term dates. Run with `npm test` from the Backend folder.
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";

process.env.ACCESS_TOKEN_SECRET = "academic-calendar-test-access-secret";
process.env.REFRESH_TOKEN_SECRET = "academic-calendar-test-refresh-secret";
delete process.env.TRUST_PROXY;

const { default: mongoose } = await import("mongoose");
const { default: app } = await import("../src/app.js");
const { startTestEnvironment, clearDatabase } = await import("./support.js");
const { default: ActivityLog, ACTIVITY_ACTIONS } = await import(
  "../src/models/activityLog.js"
);
const { generateAccessToken } = await import("../src/models/tokens.js");
const { default: AdminUser } = await import("../src/models/adminUser.js");
const { default: StaffUser } = await import("../src/models/staffUser.js");
const { default: AttendanceSession } = await import(
  "../src/models/attendanceSession.js"
);
const { default: SchoolCalendarEvent } = await import(
  "../src/models/schoolCalendarEvent.js"
);
const {
  getAcademicPeriod,
  getAcademicYearRange,
  getDefaultTermDates,
  setSavedAcademicYears,
} = await import("../src/utils/academicPeriod.js");
const { loadAcademicCalendar, migrateLegacyCalendarEventTypes } = await import(
  "../src/services/academicCalendar.js"
);

const DAY = 24 * 60 * 60 * 1000;

// The formula used before term dates could be saved, kept here to prove the
// default schedule is unchanged.
const originalFormula = (value) => {
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  const currentYearStart = new Date(Date.UTC(date.getUTCFullYear(), 8, 16));
  const startYear =
    date >= currentYearStart ? date.getUTCFullYear() : date.getUTCFullYear() - 1;
  const firstWeek = new Date(Date.UTC(startYear, 8, 16));
  firstWeek.setUTCDate(firstWeek.getUTCDate() - firstWeek.getUTCDay());
  const weekStart = new Date(date);
  weekStart.setUTCDate(weekStart.getUTCDate() - weekStart.getUTCDay());
  const elapsedWeeks = Math.floor((weekStart - firstWeek) / (7 * DAY));
  const termIndex = Math.floor(elapsedWeeks / 15);
  const academicYear = `${startYear}/${String(startYear + 1).slice(-2)}`;
  if (termIndex >= 3) {
    return { academicYear, term: null, isTermOpen: false, periodLabel: "School break" };
  }
  const week = elapsedWeeks % 15;
  const term = ["First Term", "Second Term", "Third Term"][termIndex];
  return {
    academicYear,
    term,
    isTermOpen: week < 13,
    periodLabel:
      week < 13 ? `${term}, Week ${week + 1}` : `${term} break (${week - 12} of 2 weeks)`,
  };
};

const YEAR_2026 = {
  startYear: 2026,
  terms: [
    { startDate: "2026-09-07", endDate: "2026-12-11" },
    { startDate: "2027-01-11", endDate: "2027-04-02" },
    { startDate: "2027-04-26", endDate: "2027-07-23" },
  ],
};

const dateKey = (date) => date.toISOString().slice(0, 10);
const todayUtc = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
};

let environment;
let adminToken;
let teacherToken;

const request = (method, url, { body, token } = {}) =>
  fetch(`${environment.baseUrl}${url}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });

const saveYear = (startYear, terms, extra = {}) =>
  request("PUT", `/api/academic-calendar/years/${startYear}`, {
    token: adminToken,
    body: { terms, ...extra },
  });

before(async () => {
  environment = await startTestEnvironment(app, "sms_academic_calendar_test");
});

after(async () => {
  setSavedAcademicYears([]);
  await environment?.stop();
});

beforeEach(async () => {
  await clearDatabase();
  setSavedAcademicYears([]);
  const admin = await AdminUser.create({
    fullName: "Ada Admin",
    username: "ada.admin",
    password: "admin-pass-123",
  });
  adminToken = generateAccessToken(admin);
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
  teacherToken = generateAccessToken(teacher);
});

describe("term calculation", () => {
  test("without saved dates, every day matches the original formula", () => {
    for (let time = Date.UTC(2025, 0, 1); time <= Date.UTC(2027, 11, 31); time += DAY) {
      const key = dateKey(new Date(time));
      const { source, ...period } = getAcademicPeriod(key);
      assert.equal(source, "default");
      assert.deepEqual(period, originalFormula(key), key);
    }
  });

  test("saved dates decide terms, weeks, breaks and the long vacation", () => {
    setSavedAcademicYears([YEAR_2026]);
    const at = (key) => getAcademicPeriod(key);

    assert.deepEqual(
      [at("2026-09-07").term, at("2026-09-07").isTermOpen, at("2026-09-07").periodLabel],
      ["First Term", true, "First Term, Week 1"],
    );
    assert.equal(at("2026-09-07").source, "admin");
    assert.equal(at("2026-09-14").periodLabel, "First Term, Week 2");
    assert.equal(at("2026-12-11").isTermOpen, true);

    const firstBreak = at("2026-12-20");
    assert.equal(firstBreak.term, "First Term");
    assert.equal(firstBreak.isTermOpen, false);
    assert.equal(firstBreak.periodLabel, "First Term break");
    assert.equal(firstBreak.nextTermStartDate, "2027-01-11");

    assert.equal(at("2027-01-11").periodLabel, "Second Term, Week 1");
    assert.equal(at("2027-05-03").term, "Third Term");

    const vacation = at("2027-08-10");
    assert.equal(vacation.academicYear, "2026/27");
    assert.equal(vacation.term, null);
    assert.equal(vacation.periodLabel, "Long vacation");

    // Before the saved First Term starts, the previous year's break continues.
    assert.equal(at("2026-09-01").isTermOpen, false);
    assert.equal(at("2026-09-01").academicYear, "2025/26");

    // The next year has no saved dates, so the default schedule applies.
    assert.equal(at("2027-09-20").source, "default");
    assert.equal(at("2027-09-20").academicYear, "2027/28");
  });

  test("a saved year can run past 16 September when the next year is not saved", () => {
    setSavedAcademicYears([
      {
        startYear: 2026,
        terms: [
          { startDate: "2026-10-05", endDate: "2026-12-18" },
          { startDate: "2027-01-11", endDate: "2027-04-09" },
          { startDate: "2027-05-03", endDate: "2027-09-30" },
        ],
      },
    ]);
    const late = getAcademicPeriod("2027-09-20");
    assert.equal(late.academicYear, "2026/27");
    assert.equal(late.term, "Third Term");
    assert.equal(late.isTermOpen, true);

    const range = getAcademicYearRange(2026);
    assert.equal(dateKey(range.start), "2026-10-05");
    assert.equal(dateKey(range.end), "2027-10-01");
  });

  test("default term dates run Monday to Friday", () => {
    const terms = getDefaultTermDates(2026);
    assert.equal(terms.length, 3);
    for (const term of terms) {
      assert.equal(new Date(`${term.startDate}T00:00:00Z`).getUTCDay(), 1);
      assert.equal(new Date(`${term.endDate}T00:00:00Z`).getUTCDay(), 5);
    }
  });
});

describe("term dates API", () => {
  test("an admin can save term dates and everyone sees the new current term", async () => {
    const response = await saveYear(2026, YEAR_2026.terms);
    assert.equal(response.status, 201);
    const saved = await response.json();
    assert.equal(saved.year.label, "2026/2027");
    assert.deepEqual(
      saved.year.terms.map((term) => term.startDate),
      ["2026-09-07", "2027-01-11", "2027-04-26"],
    );

    const list = await (
      await request("GET", "/api/academic-calendar/years", { token: adminToken })
    ).json();
    assert.equal(list.years.length, 1);

    const current = await request("GET", "/api/academic-calendar/current", {
      token: teacherToken,
    });
    assert.equal(current.status, 200);
    assert.deepEqual(await current.json(), getAcademicPeriod());

    const log = await ActivityLog.findOne({
      action: ACTIVITY_ACTIONS.UPDATE_TERM_DATES,
    }).lean();
    assert.equal(log.details.academicYear, "2026/2027");
    assert.equal(log.details.changes["First Term"].to, "2026-09-07 to 2026-12-11");
  });

  test("saved terms appear on the school calendars", async () => {
    const nextYear = todayUtc().getUTCFullYear() + 1;
    await saveYear(nextYear, [
      { startDate: `${nextYear}-09-07`, endDate: `${nextYear}-12-11` },
      { startDate: `${nextYear + 1}-01-11`, endDate: `${nextYear + 1}-04-02` },
      { startDate: `${nextYear + 1}-04-26`, endDate: `${nextYear + 1}-07-23` },
    ]);

    const events = await (
      await request("GET", "/api/calendar/events/teacher", { token: teacherToken })
    ).json();
    const terms = events.filter((event) => event.type === "term");
    assert.deepEqual(
      terms.map((event) => event.title),
      [
        `First Term ${nextYear}/${nextYear + 1}`,
        `Second Term ${nextYear}/${nextYear + 1}`,
        `Third Term ${nextYear}/${nextYear + 1}`,
      ],
    );
    assert.ok(terms.every((event) => event.generated));
  });

  test("dates that make no sense are rejected", async () => {
    const [first, second, third] = YEAR_2026.terms;
    const cases = [
      [[{ ...first, endDate: "2026-09-01" }, second, third], /must end on or after/],
      [[first, { ...second, startDate: "2026-12-01" }, third], /must start after the First Term ends/],
      [[{ startDate: "2025-12-15", endDate: "2026-03-06" }, second, third], /must start in 2026/],
      [[first, second, { ...third, endDate: "2028-01-05" }], /must end by 31 December 2027/],
      [[first, second], /all three terms/],
      [[first, second, { ...third, endDate: "not-a-date" }], /valid start and end date/],
    ];
    for (const [terms, message] of cases) {
      const response = await saveYear(2026, terms);
      assert.equal(response.status, 400);
      assert.match((await response.json()).message, message);
    }
  });

  test("academic years cannot overlap", async () => {
    assert.equal((await saveYear(2026, YEAR_2026.terms)).status, 201);
    const response = await saveYear(2027, [
      { startDate: "2027-07-01", endDate: "2027-12-10" },
      { startDate: "2028-01-10", endDate: "2028-04-07" },
      { startDate: "2028-04-24", endDate: "2028-07-21" },
    ]);
    assert.equal(response.status, 400);
    assert.match((await response.json()).message, /after 2026\/2027 ends/);
  });

  test("the admin is warned before saved attendance falls outside the terms", async () => {
    assert.equal((await saveYear(2026, YEAR_2026.terms)).status, 201);
    await AttendanceSession.collection.insertOne({
      classroom: new mongoose.Types.ObjectId(),
      className: "Grade 7A",
      date: new Date("2026-09-08T00:00:00Z"),
      academicYear: "2026/27",
      term: "First Term",
      markingTeacher: new mongoose.Types.ObjectId(),
      entries: [],
    });
    const shiftedTerms = [
      { startDate: "2026-09-14", endDate: "2026-12-11" },
      ...YEAR_2026.terms.slice(1),
    ];

    const warning = await saveYear(2026, shiftedTerms);
    assert.equal(warning.status, 409);
    const body = await warning.json();
    assert.equal(body.code, "ATTENDANCE_OUTSIDE_TERMS");
    assert.equal(body.count, 1);
    assert.deepEqual(body.examples, [{ date: "2026-09-08", className: "Grade 7A" }]);

    const confirmed = await saveYear(2026, shiftedTerms, {
      confirmAttendanceOutsideTerms: true,
    });
    assert.equal(confirmed.status, 200);
    const session = await AttendanceSession.findOne().lean();
    assert.equal(session.term, "First Term", "saved records keep their term");
  });

  test("removing a year's dates brings back the default schedule", async () => {
    await saveYear(2026, YEAR_2026.terms);
    assert.equal(getAcademicPeriod("2026-09-07").source, "admin");

    const response = await request("DELETE", "/api/academic-calendar/years/2026", {
      token: adminToken,
    });
    assert.equal(response.status, 200);
    assert.equal(getAcademicPeriod("2026-09-07").source, "default");
    assert.ok(
      await ActivityLog.findOne({ action: ACTIVITY_ACTIONS.DELETE_TERM_DATES }),
    );
  });

  test("only admins can change term dates; any signed-in user can read the current term", async () => {
    assert.equal((await request("GET", "/api/academic-calendar/current")).status, 401);
    assert.equal(
      (await request("GET", "/api/academic-calendar/years", { token: teacherToken }))
        .status,
      403,
    );
    assert.equal(
      (
        await request("PUT", "/api/academic-calendar/years/2026", {
          token: teacherToken,
          body: { terms: YEAR_2026.terms },
        })
      ).status,
      403,
    );
    assert.equal(
      (await request("DELETE", "/api/academic-calendar/years/2026", { token: teacherToken }))
        .status,
      403,
    );
  });

  test("attendance closes during a saved break", async (t) => {
    const today = todayUtc();
    if ([0, 6].includes(today.getUTCDay())) {
      t.skip("attendance is only marked on school days");
      return;
    }
    const startYear = new Date(today.getTime() - 60 * DAY).getUTCFullYear();
    const terms = [
      { startDate: dateKey(new Date(today.getTime() - 60 * DAY)), endDate: dateKey(new Date(today.getTime() - 10 * DAY)) },
      { startDate: dateKey(new Date(today.getTime() + 10 * DAY)), endDate: dateKey(new Date(today.getTime() + 60 * DAY)) },
      { startDate: dateKey(new Date(today.getTime() + 70 * DAY)), endDate: dateKey(new Date(today.getTime() + 120 * DAY)) },
    ];
    assert.equal((await saveYear(startYear, terms)).status, 201);

    const response = await request(
      "POST",
      `/api/attendance/classes/${new mongoose.Types.ObjectId()}/sessions`,
      {
        token: teacherToken,
        body: { call: "first", date: dateKey(today), entries: [] },
      },
    );
    assert.equal(response.status, 409);
    assert.match((await response.json()).message, /Attendance is closed/);
  });

  test("the calendar loads saved dates and old 'term date' events become holidays", async () => {
    await saveYear(2026, YEAR_2026.terms);
    setSavedAcademicYears([]);
    await loadAcademicCalendar();
    assert.equal(getAcademicPeriod("2026-09-07").source, "admin");

    await SchoolCalendarEvent.collection.insertOne({
      title: "Mid-term break",
      description: "",
      type: "term-date",
      startDate: new Date("2026-10-26T00:00:00Z"),
      endDate: new Date("2026-10-30T00:00:00Z"),
      createdBy: "admin",
    });
    await migrateLegacyCalendarEventTypes();
    const event = await SchoolCalendarEvent.findOne({ title: "Mid-term break" }).lean();
    assert.equal(event.type, "holiday");
  });
});
