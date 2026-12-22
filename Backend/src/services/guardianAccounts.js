import { randomBytes } from "node:crypto";
import GuardianUser from "../models/guardianUser.js";
import StudentUser, {
  INACTIVE_STUDENT_STATUSES,
} from "../models/studentUser.js";

const provisionGuardianAccess = async (studentId) => {
  const student = await StudentUser.findById(studentId);
  if (!student) {
    const error = new Error("Student account was not found.");
    error.statusCode = 404;
    throw error;
  }
  if (INACTIVE_STUDENT_STATUSES.includes(student.status)) {
    const error = new Error(
      "Guardian portal access cannot be provisioned for a student who has left or graduated.",
    );
    error.statusCode = 409;
    throw error;
  }

  const email =
    typeof student.guardian_email === "string"
      ? student.guardian_email.trim().toLowerCase()
      : "";
  const studentName = `${student.first_name} ${student.last_name}`;
  const fullName = student.guardian_name.trim();
  const username = email || `guardian-${student.student_id}`.toLowerCase();

  const existingGuardian = await GuardianUser.findOne(
    email ? { email } : { username },
  );
  if (existingGuardian) {
    if (!existingGuardian.students.some((id) => String(id) === String(student._id))) {
      existingGuardian.students.push(student._id);
      await existingGuardian.save();
    }
    return {
      created: false,
      username: existingGuardian.username,
      linkedExistingAccount: true,
      studentName,
    };
  }

  const temporaryPassword = randomBytes(15).toString("base64url");
  const guardian = await GuardianUser.create({
    fullName,
    username,
    ...(email ? { email } : {}),
    password: temporaryPassword,
    students: [student._id],
    mustChangePassword: true,
  });

  return {
    created: true,
    username: guardian.username,
    temporaryPassword,
    linkedExistingAccount: false,
    studentName,
  };
};

/**
 * Gives the guardian account linked to a student a new random temporary
 * password, signs that guardian out everywhere, and makes them choose a new
 * password at their next sign-in.
 */
const resetGuardianPassword = async (studentId) => {
  const student = await StudentUser.findById(studentId)
    .select("student_id first_name last_name guardian_email")
    .lean();
  if (!student) {
    const error = new Error("Student account was not found.");
    error.statusCode = 404;
    throw error;
  }

  const email =
    typeof student.guardian_email === "string"
      ? student.guardian_email.trim().toLowerCase()
      : "";
  const guardian = await GuardianUser.findOne({
    ...(email
      ? { email }
      : { username: `guardian-${student.student_id}`.toLowerCase() }),
    students: student._id,
  }).select("+refreshTokenHash");
  if (!guardian) {
    const error = new Error(
      "This student has no guardian portal account yet. Provision guardian access first.",
    );
    error.statusCode = 404;
    throw error;
  }

  const temporaryPassword = randomBytes(15).toString("base64url");
  guardian.password = temporaryPassword;
  guardian.mustChangePassword = true;
  guardian.refreshTokenHash = null;
  await guardian.save();

  return {
    guardianId: guardian._id,
    username: guardian.username,
    fullName: guardian.fullName,
    temporaryPassword,
    studentName: `${student.first_name} ${student.last_name}`,
  };
};

export { provisionGuardianAccess, resetGuardianPassword };
