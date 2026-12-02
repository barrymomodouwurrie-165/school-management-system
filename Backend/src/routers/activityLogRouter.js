import express from "express";
import mongoose from "mongoose";
import ActivityLog, { ACTIVITY_ACTIONS } from "../models/activityLog.js";
import { isAuthentic } from "../models/tokens.js";

// Read-only by design: this router only exposes GET endpoints.
const activityLogRouter = express.Router();
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;
const ACTION_VALUES = new Set(Object.values(ACTIVITY_ACTIONS));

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
      .json({ message: "Only administrators can view activity logs." });
  }

  return next();
};

const parseBoundaryDate = (value, isEnd) => {
  if (typeof value !== "string" || !value.trim()) return null;
  const trimmed = value.trim();
  // A date without a time covers the whole day.
  const date = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? new Date(`${trimmed}T${isEnd ? "23:59:59.999" : "00:00:00.000"}Z`)
    : new Date(trimmed);
  return Number.isNaN(date.getTime()) ? undefined : date;
};

const parsePositiveInteger = (value, fallback) => {
  if (value === undefined || value === "") return fallback;
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
};

const buildLogQuery = (query, userId) => {
  const filter = {};

  if (userId !== undefined) {
    if (typeof userId !== "string" || !mongoose.isValidObjectId(userId)) {
      return { error: "Provide a valid user ID." };
    }
    filter.user = new mongoose.Types.ObjectId(userId);
  }

  if (query.action !== undefined && query.action !== "") {
    const actions = String(query.action)
      .split(",")
      .map((action) => action.trim().toUpperCase())
      .filter(Boolean);
    if (!actions.length || actions.some((action) => !ACTION_VALUES.has(action))) {
      return { error: "One or more activity actions are not recognised." };
    }
    filter.action = actions.length === 1 ? actions[0] : { $in: actions };
  }

  const startDate = parseBoundaryDate(query.startDate, false);
  const endDate = parseBoundaryDate(query.endDate, true);
  if (startDate === undefined || endDate === undefined) {
    return { error: "Start and end dates must be valid dates." };
  }
  if (startDate && endDate && endDate < startDate) {
    return { error: "The end date must be on or after the start date." };
  }
  if (startDate || endDate) {
    filter.createdAt = {
      ...(startDate ? { $gte: startDate } : {}),
      ...(endDate ? { $lte: endDate } : {}),
    };
  }

  const page = parsePositiveInteger(query.page, 1);
  const limit = parsePositiveInteger(query.limit, DEFAULT_PAGE_SIZE);
  if (!page || !limit) {
    return { error: "Page and limit must be positive whole numbers." };
  }

  return { filter, page, limit: Math.min(limit, MAX_PAGE_SIZE) };
};

const getDisplayName = (user) =>
  user.fullName ||
  [user.first_name, user.last_name].filter(Boolean).join(" ") ||
  user.username ||
  "";

const serializeLog = (log) => {
  const populatedUser =
    log.user && typeof log.user === "object" && log.user._id ? log.user : null;
  return {
    id: log._id,
    action: log.action,
    details: log.details ?? {},
    ipAddress: log.ipAddress ?? "",
    userAgent: log.userAgent ?? "",
    createdAt: log.createdAt,
    user: populatedUser
      ? {
          id: populatedUser._id,
          name: getDisplayName(populatedUser),
          username: populatedUser.username ?? "",
          email: populatedUser.email ?? null,
          role: populatedUser.role ?? log.role,
        }
      : log.user
        ? {
            id: log.user,
            name: log.details?.actorUsername ?? "Deleted account",
            username: log.details?.actorUsername ?? "",
            email: null,
            role: log.role,
          }
        : null,
  };
};

const sendLogs = async (req, res, userId) => {
  const parsed = buildLogQuery(req.query, userId);
  if (parsed.error) {
    return res.status(400).json({ message: parsed.error });
  }

  const { filter, page, limit } = parsed;
  try {
    const [logs, total] = await Promise.all([
      ActivityLog.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate({
          path: "user",
          select: "fullName first_name last_name username email role",
        })
        .lean(),
      ActivityLog.countDocuments(filter),
    ]);

    return res.status(200).json({
      logs: logs.map(serializeLog),
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error) {
    console.error("Activity log retrieval failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to retrieve activity logs right now." });
  }
};

activityLogRouter.use(requireAdmin);

activityLogRouter.get("/", (req, res) =>
  sendLogs(req, res, req.query.userId === "" ? undefined : req.query.userId),
);

activityLogRouter.get("/actions", (_req, res) =>
  res.status(200).json(Object.values(ACTIVITY_ACTIONS)),
);

activityLogRouter.get("/user/:userId", (req, res) =>
  sendLogs(req, res, req.params.userId),
);

export default activityLogRouter;
