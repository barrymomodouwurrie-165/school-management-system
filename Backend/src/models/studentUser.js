import bcrypt from "bcrypt";
import mongoose from "mongoose";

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
      enum: ["Active", "Suspended", "Transferred"],
      default: "Active",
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
