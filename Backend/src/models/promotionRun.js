import mongoose from "mongoose";

export const PROMOTION_OUTCOMES = ["promote", "repeat", "graduate", "leave"];

const decisionSchema = new mongoose.Schema(
  {
    student: { type: mongoose.Schema.Types.ObjectId, ref: "StudentUser", required: true },
    studentNumber: { type: String, default: "" },
    studentName: { type: String, default: "" },
    outcome: { type: String, enum: PROMOTION_OUTCOMES, required: true },
    fromClass: { type: String, required: true },
    toClass: { type: String, default: null },
    // The student's values before the run, restored by undo.
    previous: {
      class: String,
      section: String,
      status: String,
      leftAt: { type: Date, default: null },
      accessExpiresAt: { type: Date, default: null },
    },
  },
  { _id: false },
);

// One end-of-year promotion: every Active and Suspended student's outcome
// for the academic year that ended.
const promotionRunSchema = new mongoose.Schema(
  {
    fromStartYear: { type: Number, required: true },
    // Only one run per academic year can be in effect; undone runs stay
    // for the record with isActive false.
    isActive: { type: Boolean, default: true },
    status: { type: String, enum: ["applying", "completed"], default: "applying" },
    decisions: { type: [decisionSchema], default: [] },
    summary: {
      promoted: { type: Number, default: 0 },
      repeating: { type: Number, default: 0 },
      graduated: { type: Number, default: 0 },
      left: { type: Number, default: 0 },
    },
    createdBy: { type: String, required: true },
    undoneAt: { type: Date, default: null },
    undoneBy: { type: String, default: null },
  },
  { timestamps: true },
);

promotionRunSchema.index(
  { fromStartYear: 1 },
  { unique: true, partialFilterExpression: { isActive: true }, name: "one_active_run_per_year" },
);

const PromotionRun = mongoose.model("PromotionRun", promotionRunSchema);

export default PromotionRun;
