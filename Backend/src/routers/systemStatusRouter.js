import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import ActivityLog, {
  ACTIVITY_ACTIONS,
  getLogRetentionDays,
} from "../models/activityLog.js";
import StudentUser, {
  INACTIVE_STUDENT_STATUSES,
} from "../models/studentUser.js";
import GuardianUser from "../models/guardianUser.js";
import { isAuthentic } from "../models/tokens.js";
import { getRecentErrors } from "../services/errorMonitor.js";

// Read-only by design: administrators can check the system's health here,
// but nothing on this router changes data or settings.
const systemStatusRouter = express.Router();
const DAY_IN_MILLISECONDS = 24 * 60 * 60 * 1000;
const RECENT_FAILED_LOGIN_LIMIT = 10;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const getAppVersion = (() => {
  let version;
  return () => {
    if (version === undefined) {
      try {
        const packageJson = JSON.parse(
          fs.readFileSync(path.resolve(__dirname, "..", "..", "package.json"), "utf8"),
        );
        version = packageJson.version || "unknown";
      } catch {
        version = "unknown";
      }
    }
    return version;
  };
})();

const DATABASE_STATES = {
  0: "disconnected",
  1: "connected",
  2: "connecting",
  3: "disconnecting",
};

const requireAdmin = (req, res, next) => {
  let claims;
  try {
    claims = isAuthentic(req);
  } catch {
    return res.status(401).json({ message: "A valid access token is required." });
  }

  if (claims.role !== "admin" || typeof claims.id !== "string") {
    return res
      .status(403)
      .json({ message: "Only administrators can view system status." });
  }

  return next();
};

const checkDatabase = async () => {
  const state = DATABASE_STATES[mongoose.connection.readyState] ?? "unknown";
  if (state !== "connected") {
    return { status: state, latencyMs: null };
  }

  const startedAt = process.hrtime.bigint();
  try {
    await mongoose.connection.db.admin().ping();
    return {
      status: "connected",
      latencyMs: Number((process.hrtime.bigint() - startedAt) / 1_000_000n),
    };
  } catch {
    return { status: "unreachable", latencyMs: null };
  }
};

systemStatusRouter.use(requireAdmin);

systemStatusRouter.get("/", async (_req, res) => {
  const database = await checkDatabase();
  const memory = process.memoryUsage();
  const server = {
    status: "running",
    environment: process.env.NODE_ENV || "development",
    appVersion: getAppVersion(),
    nodeVersion: process.version,
    uptimeSeconds: Math.round(process.uptime()),
    startedAt: new Date(Date.now() - process.uptime() * 1000).toISOString(),
    memoryUsedMb: Math.round(memory.rss / (1024 * 1024)),
  };
  const services = {
    studyCoachConfigured: Boolean(process.env.OPENAI_API_KEY),
    logRetentionDays: getLogRetentionDays(),
  };
  const recentErrors = getRecentErrors();

  if (database.status !== "connected") {
    return res.status(200).json({
      checkedAt: new Date().toISOString(),
      server,
      database,
      services,
      accounts: null,
      security: null,
      recentErrors,
    });
  }

  try {
    const since = new Date(Date.now() - DAY_IN_MILLISECONDS);
    const [
      loginsLastDay,
      failedLoginsLastDay,
      recentFailedLogins,
      studentsAwaitingPasswordChange,
      guardiansAwaitingPasswordChange,
    ] = await Promise.all([
      ActivityLog.countDocuments({
        action: ACTIVITY_ACTIONS.LOGIN,
        createdAt: { $gte: since },
      }),
      ActivityLog.countDocuments({
        action: ACTIVITY_ACTIONS.LOGIN_FAILED,
        createdAt: { $gte: since },
      }),
      ActivityLog.find({ action: ACTIVITY_ACTIONS.LOGIN_FAILED })
        .sort({ createdAt: -1 })
        .limit(RECENT_FAILED_LOGIN_LIMIT)
        .select("details ipAddress createdAt")
        .lean(),
      StudentUser.countDocuments({
        mustChangePassword: true,
        status: { $nin: INACTIVE_STUDENT_STATUSES },
      }),
      GuardianUser.countDocuments({ mustChangePassword: true }),
    ]);

    return res.status(200).json({
      checkedAt: new Date().toISOString(),
      server,
      database,
      services,
      accounts: {
        studentsAwaitingPasswordChange,
        guardiansAwaitingPasswordChange,
      },
      security: {
        loginsLastDay,
        failedLoginsLastDay,
        recentFailedLogins: recentFailedLogins.map((log) => ({
          identifier: log.details?.attemptedIdentifier ?? "",
          role: log.details?.attemptedRole ?? "",
          reason: log.details?.reason ?? "",
          ipAddress: log.ipAddress ?? "",
          at: log.createdAt,
        })),
      },
      recentErrors,
    });
  } catch (error) {
    console.error("System status retrieval failed:", error.message);
    return res.status(500).json({ message: "Unable to retrieve system status." });
  }
});

export default systemStatusRouter;
