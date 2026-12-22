// Works out which academic year and term a date falls in.
//
// Administrators save the start and end date of each term (see
// services/academicCalendar.js, which keeps the saved dates loaded here).
// For a year with no saved dates, the original formula is used instead: the
// year starts on 16 September and each term lasts 13 weeks followed by a
// 2-week break.
const DAY_IN_MILLISECONDS = 24 * 60 * 60 * 1000;
const WEEK_IN_MILLISECONDS = 7 * DAY_IN_MILLISECONDS;
const TERM_WEEKS = 13;
const BREAK_WEEKS = 2;
const TERM_CYCLE_WEEKS = TERM_WEEKS + BREAK_WEEKS;
const TERMS = ["First Term", "Second Term", "Third Term"];

// startYear -> [{ name, startDate, endDate }] with UTC-midnight Dates.
let savedYears = new Map();

const getUtcDate = (value) => {
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split("-").map(Number);
    return new Date(Date.UTC(year, month - 1, day));
  }

  const date = value instanceof Date ? value : new Date(value);
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
};

const toDateKey = (date) => date.toISOString().slice(0, 10);

const getWeekStart = (date) => {
  const weekStart = new Date(date);
  weekStart.setUTCDate(weekStart.getUTCDate() - weekStart.getUTCDay());
  return weekStart;
};

const getYearLabel = (startYear) =>
  `${startYear}/${String(startYear + 1).slice(-2)}`;

/**
 * Replaces the saved term dates. Each year is
 * { startYear, terms: [{ startDate, endDate }, x3] } in term order.
 */
const setSavedAcademicYears = (years) => {
  savedYears = new Map(
    years.map((year) => [
      Number(year.startYear),
      year.terms.map((term, index) => ({
        name: TERMS[index],
        startDate: getUtcDate(term.startDate),
        endDate: getUtcDate(term.endDate),
      })),
    ]),
  );
};

const getSavedTerms = (startYear) => savedYears.get(startYear) ?? null;

/** The saved years, oldest first: [{ startYear, terms }]. */
const getSavedAcademicYears = () =>
  [...savedYears.entries()]
    .sort(([first], [second]) => first - second)
    .map(([startYear, terms]) => ({
      startYear,
      terms: terms.map((term) => ({ ...term })),
    }));

const getDefaultYearStart = (startYear) =>
  new Date(Date.UTC(startYear, 8, 16));

/** The first day of an academic year: its saved First Term start, or 16 September. */
const getAcademicYearStart = (startYear) =>
  getSavedTerms(startYear)?.[0].startDate ?? getDefaultYearStart(startYear);

/**
 * The dates an academic year covers, for filtering records by year: from its
 * first day up to (not including) the next year's first day.
 */
const getAcademicYearRange = (startYear) => {
  const start = getAcademicYearStart(startYear);
  let end = getAcademicYearStart(startYear + 1);
  const savedTerms = getSavedTerms(startYear);
  if (savedTerms && savedTerms[2].endDate >= end) {
    end = new Date(savedTerms[2].endDate.getTime() + DAY_IN_MILLISECONDS);
  }
  return { start, end };
};

const getStartYearForDate = (date) => {
  const calendarYear = date.getUTCFullYear();
  if (date >= getAcademicYearStart(calendarYear)) {
    // A saved year can run past 16 September; it keeps those days unless the
    // next year has its own saved dates.
    const previousTerms = getSavedTerms(calendarYear - 1);
    if (
      !getSavedTerms(calendarYear) &&
      previousTerms &&
      date <= previousTerms[2].endDate
    ) {
      return calendarYear - 1;
    }
    return calendarYear;
  }
  return calendarYear - 1;
};

const getDefaultPeriod = (startYear, date) => {
  const firstAcademicWeek = getWeekStart(getDefaultYearStart(startYear));
  const elapsedWeeks = Math.floor(
    (getWeekStart(date) - firstAcademicWeek) / WEEK_IN_MILLISECONDS,
  );
  const termIndex = Math.floor(elapsedWeeks / TERM_CYCLE_WEEKS);
  const base = { academicYear: getYearLabel(startYear), source: "default" };

  if (elapsedWeeks < 0 || termIndex >= TERMS.length) {
    return { ...base, term: null, isTermOpen: false, periodLabel: "School break" };
  }

  const weekWithinCycle = elapsedWeeks % TERM_CYCLE_WEEKS;
  const term = TERMS[termIndex];
  return {
    ...base,
    term,
    isTermOpen: weekWithinCycle < TERM_WEEKS,
    periodLabel:
      weekWithinCycle < TERM_WEEKS
        ? `${term}, Week ${weekWithinCycle + 1}`
        : `${term} break (${weekWithinCycle - TERM_WEEKS + 1} of ${BREAK_WEEKS} weeks)`,
  };
};

const getSavedPeriod = (startYear, date, terms) => {
  const base = { academicYear: getYearLabel(startYear), source: "admin" };

  for (let index = 0; index < terms.length; index += 1) {
    const term = terms[index];
    if (date >= term.startDate && date <= term.endDate) {
      const weekNumber =
        Math.floor(
          (getWeekStart(date) - getWeekStart(term.startDate)) /
            WEEK_IN_MILLISECONDS,
        ) + 1;
      return {
        ...base,
        term: term.name,
        isTermOpen: true,
        periodLabel: `${term.name}, Week ${weekNumber}`,
        weekNumber,
        termStartDate: toDateKey(term.startDate),
        termEndDate: toDateKey(term.endDate),
        daysRemaining: Math.round((term.endDate - date) / DAY_IN_MILLISECONDS),
      };
    }

    if (date < term.startDate) {
      if (index === 0) {
        return {
          ...base,
          term: null,
          isTermOpen: false,
          periodLabel: "Before First Term",
          nextTermStartDate: toDateKey(term.startDate),
        };
      }
      const previousTerm = terms[index - 1];
      return {
        ...base,
        term: previousTerm.name,
        isTermOpen: false,
        periodLabel: `${previousTerm.name} break`,
        nextTermStartDate: toDateKey(term.startDate),
      };
    }
  }

  return { ...base, term: null, isTermOpen: false, periodLabel: "Long vacation" };
};

/**
 * Returns { academicYear: "2026/27", term, isTermOpen, periodLabel, source }
 * for a date. `term` is the current term, or the term just finished during
 * a break, or null outside the school year. `source` is "admin" when the
 * year's term dates were saved by an administrator, otherwise "default".
 */
const getAcademicPeriod = (value = new Date()) => {
  const date = getUtcDate(value);
  const startYear = getStartYearForDate(date);
  const savedTerms = getSavedTerms(startYear);
  return savedTerms
    ? getSavedPeriod(startYear, date, savedTerms)
    : getDefaultPeriod(startYear, date);
};

/**
 * Term dates the default formula gives for a year, Monday to Friday, used to
 * pre-fill the admin form for a year that has no saved dates.
 */
const getDefaultTermDates = (startYear) => {
  const firstAcademicWeek = getWeekStart(getDefaultYearStart(startYear));
  return TERMS.map((name, index) => {
    const termWeekStart = new Date(
      firstAcademicWeek.getTime() + index * TERM_CYCLE_WEEKS * WEEK_IN_MILLISECONDS,
    );
    const monday = new Date(termWeekStart.getTime() + DAY_IN_MILLISECONDS);
    const lastFriday = new Date(
      termWeekStart.getTime() +
        (TERM_WEEKS - 1) * WEEK_IN_MILLISECONDS +
        5 * DAY_IN_MILLISECONDS,
    );
    return { name, startDate: toDateKey(monday), endDate: toDateKey(lastFriday) };
  });
};

export {
  getAcademicPeriod,
  getAcademicYearRange,
  getDefaultTermDates,
  getSavedAcademicYears,
  getStartYearForDate,
  getUtcDate,
  setSavedAcademicYears,
  TERMS,
};
