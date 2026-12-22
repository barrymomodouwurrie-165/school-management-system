import bcrypt from "bcrypt";
import mongoose from "mongoose";

// Students who have left: graduates and students transferred out of the
// school. They are hidden from class lists and keep read-only access to
// their own records until accessExpiresAt.
export const INACTIVE_STUDENT_STATUSES = ["Transferred", "Graduated"];

const DAY_IN_MILLISECONDS = 24 * 60 * 60 * 1000;

/** How long graduates and leavers keep read-only access (STUDENT_ALUMNI_ACCESS_DAYS, default 365). */
export const getAlumniAccessDays = () => {
  const days = Number(process.env.STUDENT_ALUMNI_ACCESS_DAYS);
  return Number.isFinite(days) && days >= 0 ? days : 365;
};

export const getAlumniAccessExpiry = (leftAt = new Date()) =>
  new Date(leftAt.getTime() + getAlumniAccessDays() * DAY_IN_MILLISECONDS);

export const isFormerStudent = (student) =>
  INACTIVE_STUDENT_STATUSES.includes(student?.status);

/** Current students, and former students whose read-only access lasts. */
export const hasStudentPortalAccess = (student, now = new Date()) =>
  Boolean(student) &&
  (!isFormerStudent(student) ||
    (student.accessExpiresAt instanceof Date && student.accessExpiresAt > now));

/** Query filter matching hasStudentPortalAccess. */
export const studentPortalAccessFilter = (now = new Date()) => ({
  $or: [
    { status: { $nin: INACTIVE_STUDENT_STATUSES } },
    { accessExpiresAt: { $gt: now } },
  ],
});

export const STUDENT_LEADERSHIP_POSITIONS = [
  "Head Boy",
  "Head Girl",
  "Deputy Head Boy",
  "Deputy Head Girl",
  "Prefect",
  "Class Representative",
];

const studentSchema = new mongoose.Schema(
  {
    student_id: { type: String, required: true, unique: true },
    username: { type: String, required: true, unique: true, trim: true },
    // 8 allows the generated temporary password; passwords students choose
    // themselves must be 9+ characters (checked in the change-password route).
    password: { type: String, required: true, minlength: 8, select: false },
    refreshTokenHash: { type: String, select: false },
    first_name: { type: String, required: true },
    last_name: { type: String, required: true },
    date_of_birth: { type: String, required: true },
    nationality: { type: String, required: true },
    phone_number: { type: String, required: true },
    ethnicity: { type: String, required: true },
    religion: { type: String, required: true },
    previous_school: { type: String, required: true },
    gender: { type: String, required: true },
    section: { type: String, required: true },
    class: { type: String, required: true },
    leadership_position: {
      type: String,
      enum: ["", ...STUDENT_LEADERSHIP_POSITIONS],
      default: "",
    },
    enrollment_date: { type: String, required: true },
    guardian_name: { type: String, required: true },
    guardian_phone: { type: String, required: true },
    guardian_email: { type: String },
    guardian_address: { type: String, required: true },
    role: { type: String, enum: ["student"], default: "student" },
    mustChangePassword: { type: Boolean, default: false },
    status: {
      type: String,
      enum: ["Active", "Suspended", "Transferred", "Graduated"],
      default: "Active",
    },
    // Set when the student graduates or leaves the school.
    leftAt: { type: Date, default: null },
    accessExpiresAt: { type: Date, default: null },
    // A Senior admission made from this school's Junior graduate points to
    // the Junior record.
    previousStudentRecord: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "StudentUser",
      default: null,
    },
  },
  { timestamps: true },
);

studentSchema.pre("save", async function () {
  if (this.isModified("password")) {
    this.password = await bcrypt.hash(this.password, 12);
  }
});

const StudentUser = mongoose.model("StudentUser", studentSchema);

export default StudentUser;
