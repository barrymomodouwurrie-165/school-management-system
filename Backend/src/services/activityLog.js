import mongoose from "mongoose";
import ActivityLog, { ACTIVITY_USER_MODELS } from "../models/activityLog.js";
import { isAuthentic } from "../models/tokens.js";

const SENSITIVE_KEY_PATTERN =
  /pass(word)?|token|secret|hash|credential|authorization|cookie|api[-_]?key/i;
const MAX_DEPTH = 6;
const MAX_ARRAY_ITEMS = 200;
const MAX_STRING_LENGTH = 500;

const isPlainObject = (value) =>
  value !== null &&
  typeof value === "object" &&
  Object.getPrototypeOf(value) === Object.prototype;

// Removes anything that looks like a secret and trims oversized values
// (for example base64 images) before details are stored.
export const sanitizeDetails = (value, depth = 0) => {
  if (value === undefined || typeof value === "function") return undefined;
  if (value === null || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    return value.length > MAX_STRING_LENGTH
      ? `${value.slice(0, MAX_STRING_LENGTH)}…`
      : value;
  }
  if (value instanceof Date) return value;
  if (value instanceof mongoose.Types.ObjectId) return String(value);
  if (depth >= MAX_DEPTH) return "[truncated]";

  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_ARRAY_ITEMS)
      .map((item) => sanitizeDetails(item, depth + 1));
  }

  const source =
    isPlainObject(value) || typeof value.toObject !== "function"
      ? value
      : value.toObject();
  const sanitized = {};
  for (const [key, item] of Object.entries(source)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) continue;
    const cleanItem = sanitizeDetails(item, depth + 1);
    if (cleanItem !== undefined) sanitized[key] = cleanItem;
  }
  return sanitized;
};

const toComparable = (value) => {
  if (value === undefined || value === null || value === "") return null;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof mongoose.Types.ObjectId) return String(value);
  if (Array.isArray(value) || typeof value === "object") {
    return JSON.stringify(value);
  }
  return value;
};

// Returns { field: { from, to } } for the fields whose value changed.
export const getChangedFields = (before = {}, after = {}, fields) => {
  const changes = {};
  for (const field of fields) {
    const from = before?.[field];
    const to = after?.[field];
    if (toComparable(from) !== toComparable(to)) {
      changes[field] = { from: from ?? null, to: to ?? null };
    }
  }
  return changes;
};

const getActorFromRequest = (req) => {
  try {
    const claims = isAuthentic(req);
    return { id: claims.id, role: claims.role, username: claims.username };
  } catch {
    return null;
  }
};

const getRequestIp = (req) =>
  req?.ip || req?.socket?.remoteAddress || req?.connection?.remoteAddress || "";

/**
 * Records an activity without ever failing the request that triggered it.
 * The acting user is taken from the Bearer token unless `options.user`
 * ({ id, role, username }) is passed, or `options.user` is null for
 * anonymous events such as failed logins.
 */
export const logActivity = async (req, action, details = {}, options = {}) => {
  try {
    const actor = Object.hasOwn(options, "user")
      ? options.user
      : getActorFromRequest(req);
    const actorId =
      actor?.id && mongoose.isValidObjectId(String(actor.id))
        ? String(actor.id)
        : null;
    const actorRole = ACTIVITY_USER_MODELS[actor?.role] ? actor.role : null;
    const safeDetails = sanitizeDetails(details) ?? {};
    if (actor?.username && safeDetails.actorUsername === undefined) {
      safeDetails.actorUsername = actor.username;
    }

    await ActivityLog.create({
      user: actorId,
      userModel: actorId && actorRole ? ACTIVITY_USER_MODELS[actorRole] : null,
      role: actorRole,
      action,
      details: safeDetails,
      ipAddress: String(getRequestIp(req)).slice(0, 64),
      userAgent: String(req?.get?.("user-agent") ?? "").slice(0, 512),
    });
  } catch (error) {
    console.error(`Activity log write failed (${action}):`, error.message);
  }
};
