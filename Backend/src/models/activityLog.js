import mongoose from "mongoose";
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, "..", "..", ".env") });

// Add new actions here. The enum on the schema and the admin API filter
// validation both read from this list.
export const ACTIVITY_ACTIONS = Object.freeze({
  LOGIN: "LOGIN",
  LOGIN_FAILED: "LOGIN_FAILED",
  LOGOUT: "LOGOUT",
  CHANGE_PASSWORD: "CHANGE_PASSWORD",
  RESET_PASSWORD: "RESET_PASSWORD",
  CREATE_STUDENT: "CREATE_STUDENT",
  UPDATE_STUDENT: "UPDATE_STUDENT",
  DELETE_STUDENT: "DELETE_STUDENT",
  GRANT_GUARDIAN_ACCESS: "GRANT_GUARDIAN_ACCESS",
  CREATE_STAFF: "CREATE_STAFF",
  UPDATE_STAFF: "UPDATE_STAFF",
  UPDATE_STAFF_ASSIGNMENTS: "UPDATE_STAFF_ASSIGNMENTS",
  CHANGE_ROLE: "CHANGE_ROLE",
  UPDATE_ADMIN_PROFILE: "UPDATE_ADMIN_PROFILE",
  UPDATE_GRADE: "UPDATE_GRADE",
  UPDATE_RESULT_REMARKS: "UPDATE_RESULT_REMARKS",
  PUBLISH_RESULTS: "PUBLISH_RESULTS",
  UPDATE_RESULT_ENTRY_WINDOW: "UPDATE_RESULT_ENTRY_WINDOW",
  UPDATE_ATTENDANCE: "UPDATE_ATTENDANCE",
  CREATE_SUBJECT: "CREATE_SUBJECT",
  DELETE_SUBJECT: "DELETE_SUBJECT",
  CREATE_EXAM: "CREATE_EXAM",
  CREATE_CLASS: "CREATE_CLASS",
  CREATE_ANNOUNCEMENT: "CREATE_ANNOUNCEMENT",
  UPDATE_ANNOUNCEMENT: "UPDATE_ANNOUNCEMENT",
  DELETE_ANNOUNCEMENT: "DELETE_ANNOUNCEMENT",
  CREATE_NEWS: "CREATE_NEWS",
  UPDATE_NEWS: "UPDATE_NEWS",
  DELETE_NEWS: "DELETE_NEWS",
  CREATE_NOTICE: "CREATE_NOTICE",
  UPDATE_NOTICE: "UPDATE_NOTICE",
  DELETE_NOTICE: "DELETE_NOTICE",
  CREATE_CALENDAR_EVENT: "CREATE_CALENDAR_EVENT",
  UPDATE_CALENDAR_EVENT: "UPDATE_CALENDAR_EVENT",
  DELETE_CALENDAR_EVENT: "DELETE_CALENDAR_EVENT",
  UPDATE_TERM_DATES: "UPDATE_TERM_DATES",
  DELETE_TERM_DATES: "DELETE_TERM_DATES",
  MOVE_STUDENT: "MOVE_STUDENT",
  ADMIT_SENIOR: "ADMIT_SENIOR",
  PROMOTE_STUDENTS: "PROMOTE_STUDENTS",
  UNDO_PROMOTION: "UNDO_PROMOTION",
});

// There is no single User collection: each role has its own model.
export const ACTIVITY_USER_MODELS = Object.freeze({
  admin: "AdminUser",
  teacher: "StaffUser",
  student: "StudentUser",
  guardian: "GuardianUser",
});

const DEFAULT_RETENTION_DAYS = 365;

export const getLogRetentionDays = () => {
  const days = Number(process.env.LOG_RETENTION_DAYS);
  return Number.isFinite(days) && days > 0 ? days : DEFAULT_RETENTION_DAYS;
};

export const getLogRetentionSeconds = () =>
  Math.round(getLogRetentionDays() * 24 * 60 * 60);

const activityLogSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      refPath: "userModel",
      default: null,
      required: [
        function () {
          return this.action !== ACTIVITY_ACTIONS.LOGIN_FAILED;
        },
        "A user is required for this activity.",
      ],
    },
    userModel: {
      type: String,
      enum: [...Object.values(ACTIVITY_USER_MODELS), null],
      default: null,
    },
    role: {
      type: String,
      enum: [...Object.keys(ACTIVITY_USER_MODELS), null],
      default: null,
    },
    action: {
      type: String,
      enum: Object.values(ACTIVITY_ACTIONS),
      required: true,
    },
    details: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    ipAddress: {
      type: String,
      trim: true,
      maxlength: 64,
    },
    userAgent: {
      type: String,
      trim: true,
      maxlength: 512,
    },
    createdAt: {
      type: Date,
      default: Date.now,
      immutable: true,
    },
  },
  { minimize: false, versionKey: false },
);

activityLogSchema.index({ user: 1, createdAt: -1 });
activityLogSchema.index({ action: 1, createdAt: -1 });
activityLogSchema.index(
  { createdAt: 1 },
  { name: "createdAt_ttl", expireAfterSeconds: getLogRetentionSeconds() },
);

const ActivityLog = mongoose.model("ActivityLog", activityLogSchema);

// MongoDB will not change an existing TTL index through createIndex, so when
// LOG_RETENTION_DAYS changes the index is updated in place with collMod.
export const syncActivityLogRetention = async () => {
  const expireAfterSeconds = getLogRetentionSeconds();
  try {
    await ActivityLog.createCollection();
    const indexes = await ActivityLog.collection.indexes();
    const ttlIndex = indexes.find((index) => index.name === "createdAt_ttl");
    if (!ttlIndex) {
      await ActivityLog.collection.createIndex(
        { createdAt: 1 },
        { name: "createdAt_ttl", expireAfterSeconds },
      );
    } else if (ttlIndex.expireAfterSeconds !== expireAfterSeconds) {
      await mongoose.connection.db.command({
        collMod: ActivityLog.collection.collectionName,
        index: { name: "createdAt_ttl", expireAfterSeconds },
      });
    }
  } catch (error) {
    console.error("Activity log retention sync failed:", error.message);
  }
};

export default ActivityLog;
