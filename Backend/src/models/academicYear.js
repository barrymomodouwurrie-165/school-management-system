import mongoose from "mongoose";
import { TERMS } from "../utils/academicPeriod.js";

// The term dates an administrator set for one academic year. The year is
// identified by the calendar year it starts in: 2026 is "2026/2027".
const termSchema = new mongoose.Schema(
  {
    name: { type: String, enum: TERMS, required: true },
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
  },
  { _id: false },
);

const academicYearSchema = new mongoose.Schema(
  {
    startYear: { type: Number, required: true, unique: true, min: 2000, max: 2100 },
    terms: {
      type: [termSchema],
      validate: {
        validator: (terms) =>
          terms.length === TERMS.length &&
          terms.every((term, index) => term.name === TERMS[index]),
        message: "An academic year needs First, Second and Third Term, in order.",
      },
    },
    updatedBy: { type: String, required: true },
  },
  { timestamps: true },
);

const AcademicYear = mongoose.model("AcademicYear", academicYearSchema);

export default AcademicYear;
