import express from "express";
import AcademicYear from "../models/academicYear.js";
import { ACTIVITY_ACTIONS } from "../models/activityLog.js";
import { isAuthentic } from "../models/tokens.js";
import {
  findAttendanceOutsideTerms,
  getFullYearLabel,
  loadAcademicCalendar,
  validateTermDates,
} from "../services/academicCalendar.js";
import { logActivity } from "../services/activityLog.js";
import {
  getAcademicPeriod,
  getDefaultTermDates,
  getStartYearForDate,
} from "../utils/academicPeriod.js";

const academicCalendarRouter = express.Router();
const ATTENDANCE_EXAMPLE_LIMIT = 5;

const getClaims = (req, res) => {
  try {
    return isAuthentic(req);
  } catch {
    res.status(401).json({ message: "A valid access token is required." });
    return null;
  }
};

const getAdminClaims = (req, res) => {
  const claims = getClaims(req, res);
  if (!claims) return null;
  if (claims.role !== "admin" || typeof claims.id !== "string") {
    res.status(403).json({ message: "Only administrators can manage term dates." });
    return null;
  }
  return claims;
};

const parseStartYear = (value) =>
  /^\d{4}$/.test(String(value)) ? Number(value) : null;

const formatDateKey = (date) => new Date(date).toISOString().slice(0, 10);

const serializeYear = (year) => ({
  startYear: year.startYear,
  label: getFullYearLabel(year.startYear),
  terms: year.terms.map((term) => ({
    name: term.name,
    startDate: formatDateKey(term.startDate),
    endDate: formatDateKey(term.endDate),
  })),
  updatedAt: year.updatedAt,
});

// Any signed-in user: the current academic year and term.
academicCalendarRouter.get("/current", (req, res) => {
  if (!getClaims(req, res)) return;
  return res.status(200).json(getAcademicPeriod());
});

academicCalendarRouter.get("/years", async (req, res) => {
  if (!getAdminClaims(req, res)) return;

  try {
    const years = await loadAcademicCalendar();
    const savedStartYears = new Set(years.map((year) => year.startYear));
    const currentStartYear = getStartYearForDate(new Date());
    const suggestedYears = [currentStartYear, currentStartYear + 1]
      .filter((startYear) => !savedStartYears.has(startYear))
      .map((startYear) => ({
        startYear,
        label: getFullYearLabel(startYear),
        terms: getDefaultTermDates(startYear),
      }));

    return res.status(200).json({
      current: getAcademicPeriod(),
      currentStartYear,
      years: years.map(serializeYear),
      suggestedYears,
    });
  } catch (error) {
    console.error("Term dates retrieval failed:", error.message);
    return res.status(500).json({ message: "Unable to retrieve term dates." });
  }
});

academicCalendarRouter.put("/years/:startYear", async (req, res) => {
  const claims = getAdminClaims(req, res);
  if (!claims) return;

  const startYear = parseStartYear(req.params.startYear);
  const body = req.body && typeof req.body === "object" ? req.body : {};

  try {
    const [previousYear, nextYear, existingYear] = await Promise.all([
      startYear && AcademicYear.findOne({ startYear: startYear - 1 }).lean(),
      startYear && AcademicYear.findOne({ startYear: startYear + 1 }).lean(),
      startYear && AcademicYear.findOne({ startYear }),
    ]);
    const validation = validateTermDates(startYear, body.terms, {
      previousYear,
      nextYear,
    });
    if (validation.error) {
      return res.status(400).json({ message: validation.error });
    }
    const terms = validation.value;

    const outsideSessions = await findAttendanceOutsideTerms(startYear, terms);
    if (outsideSessions.length && body.confirmAttendanceOutsideTerms !== true) {
      return res.status(409).json({
        code: "ATTENDANCE_OUTSIDE_TERMS",
        message: `${outsideSessions.length} saved attendance register${outsideSessions.length === 1 ? "" : "s"} would fall outside these terms. The records keep their current term, but they will appear outside the school calendar.`,
        count: outsideSessions.length,
        examples: outsideSessions
          .slice(0, ATTENDANCE_EXAMPLE_LIMIT)
          .map((session) => ({
            date: formatDateKey(session.date),
            className: session.className,
          })),
      });
    }

    const previousTerms = existingYear ? serializeYear(existingYear).terms : null;
    const year =
      existingYear ?? new AcademicYear({ startYear, updatedBy: claims.id });
    year.terms = terms;
    year.updatedBy = claims.id;
    await year.save();
    await loadAcademicCalendar();

    const savedYear = serializeYear(year);
    logActivity(req, ACTIVITY_ACTIONS.UPDATE_TERM_DATES, {
      title: `Term dates for ${savedYear.label}`,
      academicYear: savedYear.label,
      changes: savedYear.terms.reduce((changes, term, index) => {
        const before = previousTerms?.[index];
        if (
          !before ||
          before.startDate !== term.startDate ||
          before.endDate !== term.endDate
        ) {
          changes[term.name] = {
            from: before ? `${before.startDate} to ${before.endDate}` : null,
            to: `${term.startDate} to ${term.endDate}`,
          };
        }
        return changes;
      }, {}),
      ...(outsideSessions.length
        ? { attendanceOutsideTerms: outsideSessions.length }
        : {}),
    });

    return res.status(existingYear ? 200 : 201).json({
      message: `Term dates for ${savedYear.label} saved.`,
      year: savedYear,
      current: getAcademicPeriod(),
    });
  } catch (error) {
    if (error.code === 11000) {
      return res
        .status(409)
        .json({ message: "These term dates were just saved by someone else. Reload and try again." });
    }
    if (error.name === "ValidationError") {
      return res.status(400).json({ message: error.message });
    }
    console.error("Term dates update failed:", error.message);
    return res.status(500).json({ message: "Unable to save the term dates." });
  }
});

academicCalendarRouter.delete("/years/:startYear", async (req, res) => {
  if (!getAdminClaims(req, res)) return;

  const startYear = parseStartYear(req.params.startYear);
  if (!startYear) {
    return res.status(400).json({ message: "Choose a valid academic year." });
  }

  try {
    const year = await AcademicYear.findOneAndDelete({ startYear });
    if (!year) {
      return res.status(404).json({ message: "No term dates are saved for that year." });
    }
    await loadAcademicCalendar();
    const label = getFullYearLabel(startYear);
    logActivity(req, ACTIVITY_ACTIONS.DELETE_TERM_DATES, {
      title: `Term dates for ${label}`,
      academicYear: label,
      terms: serializeYear(year).terms,
    });
    return res.status(200).json({
      message: `Term dates for ${label} removed. The default schedule applies to that year again.`,
      current: getAcademicPeriod(),
    });
  } catch (error) {
    console.error("Term dates deletion failed:", error.message);
    return res.status(500).json({ message: "Unable to remove the term dates." });
  }
});

export default academicCalendarRouter;
