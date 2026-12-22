import mongoose from "mongoose";

export const ENROLMENT_START_REASONS = [
  "admission",
  "senior-admission",
  "promotion",
  "repeat",
  "class-change",
  "grade-change",
];
export const ENROLMENT_END_REASONS = [
  "promotion",
  "repeat",
  "class-change",
  "grade-change",
  "graduation",
  "left",
];

// One period a student spent in one class. The current period
// (isCurrent true, endDate null) is the student's current class.
const classEnrolmentSchema = new mongoose.Schema(
  {
    student: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "StudentUser",
      required: true,
    },
    className: { type: String, required: true },
    grade: { type: Number, default: null },
    section: { type: String, default: null },
    academicYear: { type: String, required: true },
    startDate: { type: Date, required: true },
    endDate: { type: Date, default: null },
    isCurrent: { type: Boolean, default: true },
    startReason: { type: String, enum: ENROLMENT_START_REASONS, required: true },
    endReason: { type: String, enum: [...ENROLMENT_END_REASONS, null], default: null },
    note: { type: String, trim: true, maxlength: 500, default: "" },
    performedBy: { type: String, default: null },
    // The promotion run that opened or closed this period, so it can be undone.
    openedByRun: { type: mongoose.Schema.Types.ObjectId, ref: "PromotionRun", default: null },
    closedByRun: { type: mongoose.Schema.Types.ObjectId, ref: "PromotionRun", default: null },
  },
  { timestamps: true },
);

classEnrolmentSchema.index({ student: 1, startDate: 1 });
classEnrolmentSchema.index(
  { student: 1 },
  { unique: true, partialFilterExpression: { isCurrent: true }, name: "one_current_enrolment" },
);

const ClassEnrolment = mongoose.model("ClassEnrolment", classEnrolmentSchema);

export default ClassEnrolment;
