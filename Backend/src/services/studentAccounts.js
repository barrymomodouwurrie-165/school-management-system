import ClassRoom from "../models/classRoom.js";
import StudentUser from "../models/studentUser.js";
import StudentUsernameCounter from "../models/studentUsernameCounter.js";
import { provisionGuardianAccess } from "./guardianAccounts.js";
import { recordEnrolmentStart } from "./enrolment.js";
import { generateTemporaryPassword } from "../utils/temporaryPassword.js";

const STUDENT_ID_LIMITS = {
  Junior: 780,
  Senior: 700,
};

const getNextStudentSequence = async (section, academicYear) => {
  const counterId = `student-username-${section}-${academicYear}`;
  let counter = await StudentUsernameCounter.findById(counterId).lean();

  if (!counter) {
    const digits = section === "Junior" ? 3 : 4;
    const idPattern = new RegExp(`^${academicYear}(\\d{${digits}})$`);
    const existingStudents = await StudentUser.find({
      $or: [{ student_id: idPattern }, { username: idPattern }],
    })
      .select("student_id username")
      .lean();
    const highestSequence = existingStudents.reduce((highest, student) => {
      return [student.student_id, student.username].reduce(
        (currentHighest, identifier) => {
          const match = identifier.match(idPattern);
          return match
            ? Math.max(currentHighest, Number(match[1]))
            : currentHighest;
        },
        highest,
      );
    }, 0);

    try {
      await StudentUsernameCounter.updateOne(
        { _id: counterId },
        { $setOnInsert: { sequence: highestSequence } },
        { upsert: true },
      );
    } catch (error) {
      if (error.code !== 11000) throw error;
    }

    counter = await StudentUsernameCounter.findById(counterId).lean();
  }

  if (!counter || counter.sequence >= STUDENT_ID_LIMITS[section]) {
    return null;
  }

  const updatedCounter = await StudentUsernameCounter.findOneAndUpdate(
    { _id: counterId, sequence: { $lt: STUDENT_ID_LIMITS[section] } },
    { $inc: { sequence: 1 } },
    { new: true },
  );
  return updatedCounter?.sequence ?? null;
};

/**
 * Creates a student account with the next student ID for its section and a
 * random temporary password, then gives the guardian portal access. Throws
 * an error with statusCode 409 when the year's ID sequence is full.
 */
export const createStudentAccount = async ({
  studentData,
  sectionName,
  performedBy = null,
  startReason = "admission",
  previousStudentRecord = null,
  note = "",
}) => {
  const academicYear = String(new Date().getFullYear());
  const sequence = await getNextStudentSequence(sectionName, academicYear);
  if (sequence === null) {
    const error = new Error(
      `The ${sectionName.toLowerCase()} student ID sequence for ${academicYear} is full.`,
    );
    error.statusCode = 409;
    throw error;
  }

  const sequenceDigits = sectionName === "Junior" ? 3 : 4;
  const username = `${academicYear}${String(sequence).padStart(sequenceDigits, "0")}`;
  const password = generateTemporaryPassword(8);
  const student = await StudentUser.create({
    ...studentData,
    section: sectionName,
    student_id: username,
    username,
    password,
    mustChangePassword: true,
    status: "Active",
    previousStudentRecord,
  });
  let guardianAccess;
  try {
    guardianAccess = await provisionGuardianAccess(student._id);
  } catch (error) {
    await StudentUser.deleteOne({ _id: student._id });
    throw error;
  }
  try {
    await recordEnrolmentStart(student, { startReason, performedBy, note });
  } catch (error) {
    // The history is rebuilt from the student record when it is next needed.
    console.error("Student enrolment history write failed:", error.message);
  }

  return { student, username, password, guardianAccess };
};

const SENIOR_ADMISSION_COPIED_FIELDS = [
  "first_name",
  "last_name",
  "date_of_birth",
  "nationality",
  "phone_number",
  "ethnicity",
  "religion",
  "gender",
  "guardian_name",
  "guardian_phone",
  "guardian_email",
  "guardian_address",
];

/**
 * Admits a Junior graduate (Grade 9) to the Senior school as a new student
 * with a Senior student ID, copying their personal and guardian details.
 */
export const admitJuniorGraduateToSenior = async (
  juniorStudentId,
  { className, enrollmentDate, performedBy = null },
) => {
  const fail = (message, statusCode = 400) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
  };
  const junior = await StudentUser.findById(juniorStudentId).lean();
  if (!junior) throw fail("Student was not found.", 404);
  const juniorClassroom = await ClassRoom.findOne({ name: junior.class })
    .select("grade")
    .lean();
  if (
    junior.status !== "Graduated" ||
    junior.section !== "Junior" ||
    juniorClassroom?.grade !== 9
  ) {
    throw fail("Only students who graduated from Grade 9 can be admitted to the Senior school.", 409);
  }
  const existing = await StudentUser.findOne({ previousStudentRecord: junior._id })
    .select("student_id")
    .lean();
  if (existing) {
    throw fail(
      `This student was already admitted to the Senior school as ${existing.student_id}.`,
      409,
    );
  }
  const classroom = await ClassRoom.findOne({
    name: className,
    status: "Active",
    section: "Senior",
    grade: 10,
  }).lean();
  if (!classroom) throw fail("Choose an active Grade 10 class.");

  const studentData = Object.fromEntries(
    SENIOR_ADMISSION_COPIED_FIELDS.filter((field) => junior[field] !== undefined).map(
      (field) => [field, junior[field]],
    ),
  );
  return createStudentAccount({
    studentData: {
      ...studentData,
      class: classroom.name,
      previous_school: `Junior Secondary at this school (student ID ${junior.student_id})`,
      enrollment_date: enrollmentDate || new Date().toISOString().slice(0, 10),
    },
    sectionName: "Senior",
    performedBy,
    startReason: "senior-admission",
    previousStudentRecord: junior._id,
    note: `Admitted from Junior student ${junior.student_id}.`,
  });
};
