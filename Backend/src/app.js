import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import cookieParser from "cookie-parser";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isAuthentic } from "./models/tokens.js";
import StudentUser from "./models/studentUser.js";
import userRouter from "./routers/userRouter.js";
import communicationRouter from "./routers/communicationRouter.js";
import attendanceRouter from "./routers/attendanceRouter.js";
import academicsRouter from "./routers/academicsRouter.js";
import guardianRouter from "./routers/guardianRouter.js";
import calendarRouter from "./routers/calendarRouter.js";
import activityLogRouter from "./routers/activityLogRouter.js";
import systemStatusRouter from "./routers/systemStatusRouter.js";
import academicCalendarRouter from "./routers/academicCalendarRouter.js";
import enrolmentRouter from "./routers/enrolmentRouter.js";
import {
  hasStudentPortalAccess,
  isFormerStudent,
} from "./models/studentUser.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, "..", ".env") });

const app = express();

// Set TRUST_PROXY (e.g. "1") when running behind a reverse proxy so that
// activity logs record the client's IP address instead of the proxy's.
if (process.env.TRUST_PROXY) {
  const trustProxy = process.env.TRUST_PROXY.trim();
  app.set(
    "trust proxy",
    /^\d+$/.test(trustProxy)
      ? Number(trustProxy)
      : trustProxy === "true"
        ? true
        : trustProxy,
  );
}
const PASSWORD_CHANGE_ALLOWED_ROUTES = new Set([
  "GET /api/users/student/profile",
  "POST /api/users/student/change-password",
  "POST /api/users/logout",
]);

const allowedOrigins = [
  "http://localhost:5173",
  "https://school-management-system-six-smoky.vercel.app",
  ...(process.env.FRONTEND_URL || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
];

app.use(
  cors({
    origin: allowedOrigins,
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
  }),
);

app.use(express.json({ limit: "2mb" }));
app.use(cookieParser());
app.use(async (req, res, next) => {
  let claims;
  try {
    claims = isAuthentic(req);
  } catch {
    return next();
  }

  if (
    claims.role !== "student" ||
    typeof claims.id !== "string" ||
    PASSWORD_CHANGE_ALLOWED_ROUTES.has(`${req.method} ${req.path}`)
  ) {
    return next();
  }

  try {
    const student = await StudentUser.findById(claims.id)
      .select("mustChangePassword status accessExpiresAt")
      .lean();
    // Graduates and students who left keep read-only access for a while.
    if (isFormerStudent(student)) {
      if (!hasStudentPortalAccess(student)) {
        return res.status(403).json({
          message: "Your access to the student portal has ended.",
          code: "STUDENT_ACCESS_EXPIRED",
        });
      }
      if (req.method !== "GET") {
        return res.status(403).json({
          message: "Your student account is read-only because you have left the school.",
          code: "STUDENT_READ_ONLY",
        });
      }
    }
    if (student?.mustChangePassword) {
      return res.status(403).json({
        message: "Change your temporary password before accessing the student portal.",
        code: "PASSWORD_CHANGE_REQUIRED",
      });
    }
    return next();
  } catch (error) {
    console.error("Student password status check failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to verify student account access." });
  }
});
app.use("/api/users", userRouter);
app.use("/api/communications", communicationRouter);
app.use("/api/attendance", attendanceRouter);
app.use("/api/academics", academicsRouter);
app.use("/api/guardians", guardianRouter);
app.use("/api/calendar", calendarRouter);
app.use("/api/admin/activity-logs", activityLogRouter);
app.use("/api/admin/system-status", systemStatusRouter);
app.use("/api/academic-calendar", academicCalendarRouter);
app.use("/api/enrolment", enrolmentRouter);

export default app;
