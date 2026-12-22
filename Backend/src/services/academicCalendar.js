import AcademicYear from "../models/academicYear.js";
import AttendanceSession from "../models/attendanceSession.js";
import SchoolCalendarEvent from "../models/schoolCalendarEvent.js";
import {
  getAcademicYearRange,
  setSavedAcademicYears,
  TERMS,
} from "../utils/academicPeriod.js";

const REFRESH_INTERVAL_MS = 60_000;
let refreshTimer = null;

/** Loads every saved academic year into the term calculation. */
export const loadAcademicCalendar = async () => {
  const years = await AcademicYear.find().sort({ startYear: 1 }).lean();
  setSavedAcademicYears(years);
  return years;
};

/**
 * Loads the saved term dates now and again every minute, so a change saved
 * by another server instance is picked up too.
 */
export const startAcademicCalendarSync = async () => {
  try {
    await loadAcademicCalendar();
  } catch (error) {
    console.error("Academic calendar load failed:", error.message);
  }
  if (refreshTimer) return;
  refreshTimer = setInterval(() => {
    loadAcademicCalendar().catch((error) => {
      console.error("Academic calendar refresh failed:", error.message);
    });
  }, REFRESH_INTERVAL_MS);
  refreshTimer.unref?.();
};

/** "Term date" calendar events are now "Holiday / break" events. */
export const migrateLegacyCalendarEventTypes = async () => {
  try {
    await SchoolCalendarEvent.collection.updateMany(
      { type: "term-date" },
      { $set: { type: "holiday" } },
    );
  } catch (error) {
    console.error("Calendar event type migration failed:", error.message);
  }
};

export const getFullYearLabel = (startYear) => `${startYear}/${startYear + 1}`;

const parseDateKey = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return null;
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value
    ? null
    : date;
};

const formatDateKey = (date) => date.toISOString().slice(0, 10);

/**
 * Checks the dates an administrator entered for one academic year against
 * each other and against the neighbouring saved years. Returns
 * { value: terms } or { error: message }.
 */
export const validateTermDates = (
  startYear,
  input,
  { previousYear = null, nextYear = null } = {},
) => {
  if (!Number.isInteger(startYear) || startYear < 2000 || startYear > 2100) {
    return { error: "Choose a valid academic year." };
  }
  if (!Array.isArray(input) || input.length !== TERMS.length) {
    return { error: "Provide a start and end date for all three terms." };
  }

  const terms = [];
  for (let index = 0; index < TERMS.length; index += 1) {
    const name = TERMS[index];
    const startDate = parseDateKey(input[index]?.startDate);
    const endDate = parseDateKey(input[index]?.endDate);
    if (!startDate || !endDate) {
      return { error: `Provide a valid start and end date for the ${name}.` };
    }
    if (endDate < startDate) {
      return { error: `The ${name} must end on or after the day it starts.` };
    }
    const previousTerm = terms[index - 1];
    if (previousTerm && startDate <= previousTerm.endDate) {
      return {
        error: `The ${name} must start after the ${previousTerm.name} ends.`,
      };
    }
    terms.push({ name, startDate, endDate });
  }

  const label = getFullYearLabel(startYear);
  if (terms[0].startDate.getUTCFullYear() !== startYear) {
    return { error: `The First Term of ${label} must start in ${startYear}.` };
  }
  if (terms[2].endDate.getUTCFullYear() > startYear + 1) {
    return {
      error: `The Third Term of ${label} must end by 31 December ${startYear + 1}.`,
    };
  }
  if (previousYear && terms[0].startDate <= previousYear.terms[2].endDate) {
    return {
      error: `The First Term must start after ${getFullYearLabel(previousYear.startYear)} ends on ${formatDateKey(previousYear.terms[2].endDate)}.`,
    };
  }
  if (nextYear && terms[2].endDate >= nextYear.terms[0].startDate) {
    return {
      error: `The Third Term must end before ${getFullYearLabel(nextYear.startYear)} starts on ${formatDateKey(nextYear.terms[0].startDate)}.`,
    };
  }

  return { value: terms };
};

/**
 * Finds saved attendance in or around an academic year that would no longer
 * fall inside any of the given terms.
 */
export const findAttendanceOutsideTerms = async (startYear, terms) => {
  const currentRange = getAcademicYearRange(startYear);
  const rangeStart = new Date(
    Math.min(currentRange.start.getTime(), terms[0].startDate.getTime()),
  );
  const rangeEnd = new Date(
    Math.max(
      currentRange.end.getTime(),
      terms[2].endDate.getTime() + 24 * 60 * 60 * 1000,
    ),
  );
  const sessions = await AttendanceSession.find({
    date: { $gte: rangeStart, $lt: rangeEnd },
  })
    .select("date className")
    .sort({ date: 1 })
    .lean();

  return sessions.filter(
    (session) =>
      !terms.some(
        (term) => session.date >= term.startDate && session.date <= term.endDate,
      ),
  );
};
