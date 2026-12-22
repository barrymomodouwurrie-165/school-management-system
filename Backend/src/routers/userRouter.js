import express from "express";
import mongoose from "mongoose";
import {
  generateAccessToken,
  generateRefreshToken,
  isAuthentic,
  matchesRefreshTokenHash,
  REFRESH_TOKEN_TTL_MS,
  verifyRefreshToken,
} from "../models/tokens.js";
import bcrypt from "bcrypt";
import AdminUser from "../models/adminUser.js";
import StaffUser from "../models/staffUser.js";
import StudentUser, {
  getAlumniAccessExpiry,
  hasStudentPortalAccess,
  isFormerStudent,
  STUDENT_LEADERSHIP_POSITIONS,
} from "../models/studentUser.js";
import GuardianUser from "../models/guardianUser.js";
import AttendanceSession from "../models/attendanceSession.js";
import StudentReport from "../models/studentReport.js";
import FeedbackSubmission from "../models/feedbackSubmission.js";
import StudentResult from "../models/studentResult.js";
import ClassRoom from "../models/classRoom.js";
import Subject from "../models/subject.js";
import {
  getSubjectAvailabilityData,
  isSubjectAvailableForClass,
} from "../data/subjectCatalog.js";
import staffRegister from "../controllers/staffRegister.js";
import studentRegister from "../controllers/studentRegister.js";
import {
  provisionGuardianAccess,
  resetGuardianPassword,
} from "../services/guardianAccounts.js";
import { getChangedFields, logActivity } from "../services/activityLog.js";
import { ACTIVITY_ACTIONS } from "../models/activityLog.js";
import {
  closeEnrolment,
  recordEnrolmentStart,
} from "../services/enrolment.js";

const userRouter = express.Router();
const REFRESH_TOKEN_COOKIE_NAME = "refreshToken";
const REFRESH_TOKEN_COOKIE_PATH = "/api/users";

const getRefreshTokenCookieOptions = () => {
  const isProduction = process.env.NODE_ENV === "production";
  return {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? "none" : "lax",
    path: REFRESH_TOKEN_COOKIE_PATH,
  };
};

const getUserModelForRole = (role) =>
  ({
    admin: AdminUser,
    teacher: StaffUser,
    student: StudentUser,
    guardian: GuardianUser,
  })[role] || null;

const clearRefreshTokenCookie = (res) =>
  res.clearCookie(
    REFRESH_TOKEN_COOKIE_NAME,
    getRefreshTokenCookieOptions(),
  );

const LEGACY_SUBJECT_NAMES = {
  "G.Science": "General Science",
  Civic: "Civic Education",
  "S.E.S": "Social and Environmental Studies",
  "I.R.k": "I.R.K",
  Literature: "Literature in English",
  "F.Accounting": "Financial Accounting",
  "C.Accounting": "Cost Accounting",
};
const SCHOOL_BLOCKS = [
  "Grade 7",
  "Grade 8",
  "Grade 9",
  "Grade 10",
  "Grade 11",
  "Grade 12",
];
const isValidStaffStatus = (value) =>
  typeof value === "string" && value.trim().length > 0 && value.trim().length <= 64;
const EDITABLE_STAFF_FIELDS = [
  "first_name",
  "last_name",
  "gender",
  "nationality",
  "phone_number",
  "email",
  "address",
  "ethnicity",
  "marital_status",
  "qualification",
  "subject_taught",
  "department",
  "section",
  "employment_type",
  "start_date",
  "username",
  "staff_position",
];

const STUDENT_RECORD_FIELDS = [
  "first_name",
  "last_name",
  "date_of_birth",
  "nationality",
  "phone_number",
  "ethnicity",
  "religion",
  "previous_school",
  "gender",
  "section",
  "class",
  "leadership_position",
  "enrollment_date",
  "guardian_name",
  "guardian_phone",
  "guardian_email",
  "guardian_address",
  "status",
];

const getStaffLogTarget = (staff) => ({
  targetType: "staff",
  targetId: staff._id,
  staffId: staff.staff_id,
  name: `${staff.first_name} ${staff.last_name}`,
});

const logRoleChange = (req, target, field, change) => {
  if (!change) return;
  logActivity(req, ACTIVITY_ACTIONS.CHANGE_ROLE, {
    ...target,
    field,
    from: change.from,
    to: change.to,
  });
};

const logStaffChanges = (req, previousStaff, staff) => {
  const target = getStaffLogTarget(staff);
  const changes = getChangedFields(
    previousStaff,
    staff,
    EDITABLE_STAFF_FIELDS.filter((field) => field !== "staff_position"),
  );
  if (Object.keys(changes).length) {
    logActivity(req, ACTIVITY_ACTIONS.UPDATE_STAFF, { ...target, changes });
  }
  logRoleChange(
    req,
    target,
    "staff_position",
    getChangedFields(previousStaff, staff, ["staff_position"]).staff_position,
  );
};

const logStaffAssignmentChanges = (req, previousAssignments, staff) => {
  const target = getStaffLogTarget(staff);
  const changes = getChangedFields(previousAssignments, staff.toObject(), [
    "assigned_classes",
    "assigned_subjects",
    "class_subject_assignments",
    "assigned_block",
  ]);
  if (Object.keys(changes).length) {
    logActivity(req, ACTIVITY_ACTIONS.UPDATE_STAFF_ASSIGNMENTS, {
      ...target,
      changes,
    });
  }
  logRoleChange(
    req,
    target,
    "staff_position",
    getChangedFields(previousAssignments, staff, ["staff_position"])
      .staff_position,
  );
};

const logStudentChanges = (req, previousStudent, student) => {
  const target = {
    targetType: "student",
    targetId: student._id,
    studentId: student.student_id,
    name: `${student.first_name} ${student.last_name}`,
  };
  const changes = getChangedFields(
    previousStudent,
    student,
    STUDENT_RECORD_FIELDS.filter((field) => field !== "leadership_position"),
  );
  if (Object.keys(changes).length) {
    logActivity(req, ACTIVITY_ACTIONS.UPDATE_STUDENT, { ...target, changes });
  }
  logRoleChange(
    req,
    target,
    "leadership_position",
    getChangedFields(previousStudent, student, ["leadership_position"])
      .leadership_position,
  );
};

const isAdminRequest = (req, res) => {
  let claims;
  try {
    claims = isAuthentic(req);
  } catch {
    res.status(401).json({ message: "A valid access token is required." });
    return false;
  }

  if (claims.role !== "admin") {
    res.status(403).json({ message: "Only administrators can access user records." });
    return false;
  }

  return true;
};

const getAdminId = (req) => {
  try {
    return isAuthentic(req).id ?? null;
  } catch {
    return null;
  }
};

const getAdminClaims = (req, res) => {
  let claims;
  try {
    claims = isAuthentic(req);
  } catch {
    res.status(401).json({ message: "A valid access token is required." });
    return null;
  }

  if (claims.role !== "admin" || typeof claims.id !== "string") {
    res.status(403).json({ message: "Only administrators can access this profile." });
    return null;
  }

  return claims;
};

const serializeAdminProfile = (admin) => ({
  id: admin._id,
  fullName: admin.fullName || "",
  username: admin.username,
  profilePicture: admin.profilePicture || "",
});

userRouter.get("/admin/profile", async (req, res) => {
  const claims = getAdminClaims(req, res);
  if (!claims) return;

  try {
    const admin = await AdminUser.findById(claims.id);
    if (!admin) {
      return res.status(404).json({ message: "Admin account was not found." });
    }

    return res.status(200).json(serializeAdminProfile(admin));
  } catch (error) {
    console.error("Admin profile retrieval failed:", error.message);
    return res.status(500).json({ message: "Unable to retrieve admin profile." });
  }
});

userRouter.get("/admin/public-profile", async (_req, res) => {
  try {
    const admin = await AdminUser.findOne({
      fullName: { $exists: true, $ne: "" },
    })
      .sort({ updatedAt: -1, _id: 1 })
      .select("fullName profilePicture");
    if (!admin) {
      return res.status(404).json({ message: "Admin profile is unavailable." });
    }

    return res.status(200).json({
      fullName: admin.fullName || "",
      profilePicture: admin.profilePicture || "",
    });
  } catch (error) {
    console.error("Public admin profile retrieval failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to retrieve admin profile." });
  }
});

userRouter.put("/admin/profile", async (req, res) => {
  const claims = getAdminClaims(req, res);
  if (!claims) return;

  const body = req.body && typeof req.body === "object" ? req.body : {};
  const fullName = typeof body.fullName === "string" ? body.fullName.trim() : "";
  const username =
    typeof body.username === "string" ? body.username.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";

  if (!fullName || fullName.length > 120 || !username || username.length > 64) {
    return res.status(400).json({
      message: "Provide a full name (up to 120 characters) and username (up to 64 characters).",
    });
  }
  if (password && password.length < 6) {
    return res
      .status(400)
      .json({ message: "Password must be at least 6 characters long." });
  }
  if (password.length > 128) {
    return res.status(400).json({ message: "Password is too long." });
  }

  let profilePicture;
  if (Object.hasOwn(body, "profilePicture")) {
    profilePicture = body.profilePicture;
    if (profilePicture !== null && profilePicture !== "") {
      if (
        typeof profilePicture !== "string" ||
        profilePicture.length > 1500000 ||
        !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(
          profilePicture,
        )
      ) {
        return res.status(400).json({
          message: "Profile picture must be a JPEG, PNG, or WebP image under 1.1 MB.",
        });
      }
    }
  }

  try {
    const admin = await AdminUser.findById(claims.id).select("+password");
    if (!admin) {
      return res.status(404).json({ message: "Admin account was not found." });
    }

    const previousProfile = {
      fullName: admin.fullName,
      username: admin.username,
      profilePicture: admin.profilePicture,
    };
    admin.fullName = fullName;
    admin.username = username;
    if (password) admin.password = password;
    if (profilePicture !== undefined) admin.profilePicture = profilePicture;
    await admin.save();
    const profileChanges = getChangedFields(previousProfile, admin, [
      "fullName",
      "username",
    ]);
    const pictureChanged =
      (previousProfile.profilePicture || "") !== (admin.profilePicture || "");
    if (Object.keys(profileChanges).length || pictureChanged || password) {
      logActivity(req, ACTIVITY_ACTIONS.UPDATE_ADMIN_PROFILE, {
        changes: profileChanges,
        profilePictureChanged: pictureChanged,
        credentialsChanged: Boolean(password),
      });
    }

    return res.status(200).json({
      message: "Admin profile updated successfully.",
      profile: serializeAdminProfile(admin),
      accessToken: generateAccessToken(admin),
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ message: "That username is already in use." });
    }
    if (error.name === "ValidationError" || error.name === "CastError") {
      return res.status(400).json({ message: error.message });
    }
    console.error("Admin profile update failed:", error.message);
    return res.status(500).json({ message: "Unable to update admin profile." });
  }
});

userRouter.get("/teacher/profile", async (req, res) => {
  let claims;
  try {
    claims = isAuthentic(req);
  } catch {
    return res
      .status(401)
      .json({ message: "A valid access token is required." });
  }

  if (claims.role !== "teacher" || typeof claims.id !== "string") {
    return res
      .status(403)
      .json({ message: "Only teachers can access their profile." });
  }

  try {
    const staff = await StaffUser.findById(claims.id)
      .select(
        "first_name last_name gender email phone_number staff_id department subject_taught assigned_subjects assigned_classes staff_position section profile_image",
      )
      .lean();
    if (!staff) {
      return res.status(404).json({ message: "Teacher account was not found." });
    }

    const classes = await ClassRoom.find({
      class_teacher: staff._id,
      status: "Active",
    })
      .select("name")
      .sort({ name: 1 })
      .lean();

    return res.status(200).json({
      id: String(staff._id),
      firstName: staff.first_name,
      lastName: staff.last_name,
      fullName: `${staff.first_name} ${staff.last_name}`,
      gender: staff.gender,
      email: staff.email,
      phoneNumber: staff.phone_number,
      staffId: staff.staff_id,
      department: staff.department,
      primarySubject:
        LEGACY_SUBJECT_NAMES[staff.subject_taught] ?? staff.subject_taught,
      assignedSubjects: (staff.assigned_subjects ?? []).map(
        (subject) => LEGACY_SUBJECT_NAMES[subject] ?? subject,
      ),
      assignedClasses: staff.assigned_classes ?? [],
      classTeacherClasses: classes.map((classroom) => classroom.name),
      position: staff.staff_position,
      section: staff.section,
      profilePicture: staff.profile_image ?? "",
    });
  } catch (error) {
    console.error("Teacher profile retrieval failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to retrieve teacher profile." });
  }
});

userRouter.get("/admin/dashboard-overview", async (req, res) => {
  if (!isAdminRequest(req, res)) return;

  const now = new Date();
  const dayStart = new Date(now);
  dayStart.setUTCHours(0, 0, 0, 0);
  const dayEnd = new Date(dayStart);
  dayEnd.setUTCDate(dayEnd.getUTCDate() + 1);
  const todayFilter = { $gte: dayStart, $lt: dayEnd };

  try {
    const [
      totalStudents,
      maleStudents,
      femaleStudents,
      staffMembers,
      maleStaff,
      femaleStaff,
      activeClassrooms,
      enrolledStudents,
      studentLeaders,
      dailyAttendanceSessions,
      reports,
      feedback,
      attendanceSessions,
      resultEntries,
    ] = await Promise.all([
      StudentUser.countDocuments({ status: { $in: ["Active", "Suspended"] } }),
      StudentUser.countDocuments({
        status: { $in: ["Active", "Suspended"] },
        gender: { $regex: /^male$/i },
      }),
      StudentUser.countDocuments({
        status: { $in: ["Active", "Suspended"] },
        gender: { $regex: /^female$/i },
      }),
      StaffUser.find()
        .select("department first_name last_name staff_position assigned_block")
        .lean(),
      StaffUser.countDocuments({ gender: { $regex: /^male$/i } }),
      StaffUser.countDocuments({ gender: { $regex: /^female$/i } }),
      ClassRoom.find({ status: "Active" }).select("_id name grade").lean(),
      StudentUser.find({ status: { $in: ["Active", "Suspended"] } })
        .select("_id class gender")
        .lean(),
      StudentUser.find({
        status: "Active",
        leadership_position: {
          $in: [
            "Head Boy",
            "Head Girl",
            "Deputy Head Boy",
            "Deputy Head Girl",
          ],
        },
      })
        .select("_id first_name last_name class leadership_position")
        .sort({ leadership_position: 1, last_name: 1, first_name: 1 })
        .lean(),
      AttendanceSession.find({ date: todayFilter })
        .select("classroom firstCallSavedAt secondCallSavedAt entries")
        .lean(),
      StudentReport.find({ createdAt: todayFilter })
        .sort({ createdAt: -1 })
        .select(
          "reportedStudent category submittedByRole submittedByName createdAt",
        )
        .lean(),
      FeedbackSubmission.find({ createdAt: todayFilter })
        .sort({ createdAt: -1 })
        .select(
          "type category subject anonymous submittedByRole submittedByName createdAt",
        )
        .lean(),
      AttendanceSession.find({
        $or: [
          { firstCallSavedAt: todayFilter },
          { secondCallSavedAt: todayFilter },
        ],
      })
        .sort({ updatedAt: -1 })
        .populate("markingTeacher", "first_name last_name")
        .select(
          "className markingTeacher firstCallSavedAt secondCallSavedAt updatedAt",
        )
        .lean(),
      StudentResult.find({ updatedAt: todayFilter })
        .sort({ updatedAt: -1 })
        .populate("enteredBy", "first_name last_name")
        .select(
          "className subject academicYear evaluationPeriod enteredBy updatedAt",
        )
        .lean(),
    ]);

    const studentsByClass = new Map();
    for (const student of enrolledStudents) {
      const classStudents = studentsByClass.get(student.class) ?? [];
      classStudents.push(student);
      studentsByClass.set(student.class, classStudents);
    }

    const attendanceByClassroom = new Map(
      dailyAttendanceSessions.map((session) => [
        String(session.classroom),
        session,
      ]),
    );
    const classAttendancePercentages = activeClassrooms.map((classroom) => {
      const students = studentsByClass.get(classroom.name) ?? [];
      const session = attendanceByClassroom.get(String(classroom._id));
      if (students.length === 0) return session?.firstCallSavedAt ? 100 : 0;

      const attendedStudentIds = new Set(
        (session?.entries ?? [])
          .filter((entry) => entry.firstCall || entry.secondCall)
          .map((entry) => String(entry.student)),
      );
      const attended = students.filter((student) =>
        attendedStudentIds.has(String(student._id)),
      ).length;
      return (attended / students.length) * 100;
    });
    const attendancePercentage =
      classAttendancePercentages.length === 0
        ? null
        : Math.round(
            (classAttendancePercentages.reduce(
              (total, percentage) => total + percentage,
              0,
            ) /
              classAttendancePercentages.length) *
              10,
          ) / 10;
    const completedClasses = activeClassrooms.filter((classroom) =>
      dailyAttendanceSessions.some(
        (session) =>
          String(session.classroom) === String(classroom._id) &&
          session.secondCallSavedAt,
      ),
    ).length;
    const departments = new Map();
    for (const staff of staffMembers) {
      const departmentName = staff.department?.trim();
      if (!departmentName) continue;

      const departmentKey = departmentName.toLocaleLowerCase();
      const department =
        departments.get(departmentKey) ??
        { name: departmentName, headOfDepartment: [], staffCount: 0 };
      department.staffCount += 1;
      if (staff.staff_position === "H.O.D") {
        department.headOfDepartment.push(
          `${staff.first_name} ${staff.last_name}`,
        );
      }
      departments.set(departmentKey, department);
    }
    const facultyStatus = [...departments.values()]
      .map((department) => ({
        ...department,
        headOfDepartment:
          department.headOfDepartment.join(", ") || "Not assigned",
      }))
      .sort((first, second) => first.name.localeCompare(second.name));
    const headOfBlocks = SCHOOL_BLOCKS.map((block) => {
      const grade = Number(block.replace("Grade ", ""));
      const blockClassNames = activeClassrooms
        .filter((classroom) => classroom.grade === grade)
        .map((classroom) => classroom.name);
      const totalStudents = blockClassNames.reduce(
        (total, className) =>
          total + (studentsByClass.get(className)?.length ?? 0),
        0,
      );
      const blockStudents = blockClassNames.flatMap(
        (className) => studentsByClass.get(className) ?? [],
      );

      return {
        block,
        totalStudents,
        maleStudents: blockStudents.filter(
          (student) => student.gender?.toLowerCase() === "male",
        ).length,
        femaleStudents: blockStudents.filter(
          (student) => student.gender?.toLowerCase() === "female",
        ).length,
        heads:
          staffMembers
            .filter(
              (staff) =>
                staff.staff_position === "H.O.B" &&
                staff.assigned_block === block,
            )
            .map((staff) => `${staff.first_name} ${staff.last_name}`)
            .join(", ") || "Not assigned",
      };
    });

    const activities = [
      ...reports.map((report) => ({
        id: `report-${report._id}`,
        type: "report",
        title: `${report.submittedByRole === "student" ? "Student" : "Staff"} reported a student`,
        detail: `${report.reportedStudent} · ${report.category}`,
        actor: report.submittedByName,
        createdAt: report.createdAt,
      })),
      ...feedback.map((submission) => ({
        id: `feedback-${submission._id}`,
        type: submission.type,
        title: `${submission.submittedByRole === "student" ? "Student" : "Staff"} sent a ${submission.type}`,
        detail: submission.subject || submission.category,
        actor: submission.anonymous
          ? "Anonymous"
          : submission.submittedByName,
        createdAt: submission.createdAt,
      })),
      ...attendanceSessions.map((session) => ({
        id: `attendance-${session._id}`,
        type: "attendance",
        title: "Class register marked",
        detail: session.className,
        actor: session.markingTeacher
          ? `${session.markingTeacher.first_name} ${session.markingTeacher.last_name}`
          : "Staff member",
        createdAt:
          session.secondCallSavedAt ??
          session.firstCallSavedAt ??
          session.updatedAt,
      })),
      ...resultEntries.map((entry) => ({
        id: `result-${entry._id}`,
        groupKey: [
          entry.className,
          entry.subject,
          entry.academicYear,
          entry.evaluationPeriod,
          String(entry.enteredBy?._id ?? ""),
          new Date(entry.updatedAt).toISOString().slice(0, 16),
        ].join("|"),
        type: "results",
        title: "Student results entered",
        detail: `${entry.subject} · ${entry.className} · ${entry.evaluationPeriod}`,
        actor: entry.enteredBy
          ? `${entry.enteredBy.first_name} ${entry.enteredBy.last_name}`
          : "Staff member",
        createdAt: entry.updatedAt,
      })),
    ];

    const recentActivities = [
      ...new Map(
        activities.map((activity) => [
          activity.groupKey ?? activity.id,
          activity,
        ]),
      ).values(),
    ]
      .sort(
        (first, second) =>
          new Date(second.createdAt) - new Date(first.createdAt),
      )
      .map(({ groupKey, ...activity }) => activity);

    return res.status(200).json({
      stats: {
        totalStudents,
        maleStudents,
        femaleStudents,
        totalStaff: staffMembers.length,
        maleStaff,
        femaleStaff,
        attendancePercentage,
        completedClasses,
        totalClasses: activeClassrooms.length,
      },
      facultyStatus,
      headOfBlocks,
      studentLeaders: studentLeaders.map((student) => ({
        id: String(student._id),
        name: `${student.first_name} ${student.last_name}`,
        className: student.class,
        position: student.leadership_position,
      })),
      recentActivities,
    });
  } catch (error) {
    console.error("Admin dashboard overview retrieval failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to retrieve dashboard overview." });
  }
});

userRouter.get("/student/profile", async (req, res) => {
  let claims;
  try {
    claims = isAuthentic(req);
  } catch {
    return res
      .status(401)
      .json({ message: "A valid access token is required." });
  }

  if (claims.role !== "student" || typeof claims.id !== "string") {
    return res
      .status(403)
      .json({ message: "Only students can access their profile." });
  }

  try {
    const student = await StudentUser.findById(claims.id)
      .select(
        "student_id first_name last_name gender date_of_birth nationality phone_number ethnicity religion previous_school section class enrollment_date guardian_name guardian_phone guardian_email guardian_address status mustChangePassword accessExpiresAt",
      )
      .lean();
    if (!student) {
      return res.status(404).json({ message: "Student account was not found." });
    }

    const classroom = await ClassRoom.findOne({
      name: student.class,
      status: "Active",
    })
      .populate(
        "class_teacher",
        "first_name last_name phone_number email",
      )
      .lean();
    const classTeacher = classroom?.class_teacher;

    return res.status(200).json({
      id: String(student._id),
      fullName: `${student.first_name} ${student.last_name}`,
      studentId: student.student_id,
      section: student.section,
      className: student.class,
      enrollmentDate: student.enrollment_date,
      status: student.status,
      mustChangePassword: Boolean(student.mustChangePassword),
      readOnly: isFormerStudent(student),
      accessExpiresAt: student.accessExpiresAt ?? null,
      gender: student.gender,
      dateOfBirth: student.date_of_birth,
      nationality: student.nationality,
      phoneNumber: student.phone_number,
      ethnicity: student.ethnicity,
      religion: student.religion,
      previousSchool: student.previous_school,
      guardian: {
        name: student.guardian_name,
        phoneNumber: student.guardian_phone,
        email: student.guardian_email ?? "",
        address: student.guardian_address,
      },
      classTeacher: classTeacher
        ? {
            name: `${classTeacher.first_name} ${classTeacher.last_name}`,
            phoneNumber: classTeacher.phone_number,
            email: classTeacher.email,
          }
        : null,
    });
  } catch (error) {
    console.error("Student profile retrieval failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to retrieve student profile." });
  }
});

userRouter.post("/student/change-password", async (req, res) => {
  let claims;
  try {
    claims = isAuthentic(req);
  } catch {
    return res
      .status(401)
      .json({ message: "A valid access token is required." });
  }

  if (claims.role !== "student" || typeof claims.id !== "string") {
    return res
      .status(403)
      .json({ message: "Only students can change their password." });
  }

  const { currentPassword, newPassword } = req.body ?? {};
  if (
    typeof currentPassword !== "string" ||
    typeof newPassword !== "string" ||
    newPassword.length < 9 ||
    newPassword.length > 128
  ) {
    return res.status(400).json({
      message: "Provide your temporary password and a new password of 9 to 128 characters.",
    });
  }
  if (currentPassword === newPassword) {
    return res.status(400).json({
      message: "Choose a new password different from your temporary password.",
    });
  }

  try {
    const student = await StudentUser.findById(claims.id).select("+password");
    if (!student) {
      return res.status(404).json({ message: "Student account was not found." });
    }
    if (!(await bcrypt.compare(currentPassword, student.password))) {
      return res.status(401).json({ message: "Current password is incorrect." });
    }

    student.password = newPassword;
    student.mustChangePassword = false;
    await student.save();
    logActivity(req, ACTIVITY_ACTIONS.CHANGE_PASSWORD, {
      targetType: "student",
      targetId: student._id,
    });
    return res.status(200).json({ message: "Password updated successfully." });
  } catch (error) {
    if (error.name === "ValidationError") {
      return res.status(400).json({ message: error.message });
    }
    console.error("Student password change failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to update the student password." });
  }
});

userRouter.get("/student/classmates", async (req, res) => {
  let claims;
  try {
    claims = isAuthentic(req);
  } catch {
    return res
      .status(401)
      .json({ message: "A valid access token is required." });
  }

  if (claims.role !== "student" || typeof claims.id !== "string") {
    return res
      .status(403)
      .json({ message: "Only students can view classmates." });
  }

  try {
    const student = await StudentUser.findById(claims.id)
      .select("class")
      .lean();
    if (!student) {
      return res.status(404).json({ message: "Student account was not found." });
    }

    const classmates = await StudentUser.find({
      class: student.class,
      _id: { $ne: student._id },
      status: "Active",
    })
      .select("student_id first_name last_name gender guardian_address")
      .sort({ last_name: 1, first_name: 1 })
      .lean();

    return res.status(200).json(
      classmates.map((classmate) => ({
        id: String(classmate._id),
        studentId: classmate.student_id,
        name: `${classmate.first_name} ${classmate.last_name}`,
        gender: classmate.gender,
        address: classmate.guardian_address,
      })),
    );
  } catch (error) {
    console.error("Student classmates retrieval failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to retrieve your classmates." });
  }
});

userRouter.get("/student/subjects", async (req, res) => {
  let claims;
  try {
    claims = isAuthentic(req);
  } catch {
    return res
      .status(401)
      .json({ message: "A valid access token is required." });
  }

  if (claims.role !== "student" || typeof claims.id !== "string") {
    return res
      .status(403)
      .json({ message: "Only students can view their class subjects." });
  }

  try {
    const student = await StudentUser.findById(claims.id)
      .select("class")
      .lean();
    if (!student) {
      return res.status(404).json({ message: "Student account was not found." });
    }

    const classroom = await ClassRoom.findOne({ name: student.class }).lean();
    if (!classroom) {
      return res.status(404).json({
        message: "Your current classroom could not be found.",
      });
    }

    const subjects = await Subject.find({
      section: classroom.section,
      isActive: true,
    })
      .sort({ name: 1 })
      .lean();
    const assignedStaff = await StaffUser.find({
      assigned_classes: classroom.name,
    })
      .select(
        "first_name last_name assigned_subjects subject_taught class_subject_assignments",
      )
      .lean();

    return res.status(200).json({
      className: classroom.name,
      subjects: subjects
        .filter((subject) => isSubjectAvailableForClass(subject, classroom))
        .map((subject) => {
          const subjectTeachers = assignedStaff
            .filter((staff) => {
              const taughtSubjects = staff.assigned_subjects?.length
                ? staff.assigned_subjects
                : [staff.subject_taught];
              const classAssignment = staff.class_subject_assignments?.find(
                (assignment) => assignment.className === classroom.name,
              );
              const subjectsForClass =
                classAssignment?.subjects ?? taughtSubjects;
              return subjectsForClass.some(
                (taughtSubject) =>
                  (LEGACY_SUBJECT_NAMES[taughtSubject] ?? taughtSubject) ===
                  subject.name,
              );
            })
            .map((staff) => `${staff.first_name} ${staff.last_name}`);

          return {
            id: String(subject._id),
            name: subject.name,
            teachers: subjectTeachers,
          };
        }),
    });
  } catch (error) {
    console.error("Student subjects retrieval failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to retrieve your class subjects." });
  }
});

userRouter.get("/staff", async (req, res) => {
  if (!isAdminRequest(req, res)) return;

  try {
    const staff = await StaffUser.find()
      .select(
        "first_name last_name gender nationality phone_number email address ethnicity marital_status staff_id qualification subject_taught department section employment_type start_date username staff_position profile_image assigned_classes assigned_subjects",
      )
      .sort({ last_name: 1, first_name: 1 })
      .lean();

    return res.status(200).json(staff);
  } catch (error) {
    console.error("Staff list retrieval failed:", error.message);
    return res.status(500).json({ message: "Unable to retrieve staff records." });
  }
});

userRouter.put("/staff/:staffId/password", async (req, res) => {
  if (!isAdminRequest(req, res)) return;

  const staffId =
    typeof req.params.staffId === "string" ? req.params.staffId.trim() : "";
  const { newPassword } = req.body ?? {};
  if (!staffId) {
    return res.status(400).json({ message: "Staff ID is required." });
  }
  if (
    typeof newPassword !== "string" ||
    newPassword.length < 6 ||
    newPassword.length > 128
  ) {
    return res.status(400).json({
      message: "Password must be between 6 and 128 characters.",
    });
  }

  try {
    const staff = await StaffUser.findOne({ staff_id: staffId }).select(
      "+refreshTokenHash",
    );
    if (!staff) {
      return res.status(404).json({ message: "Staff member was not found." });
    }

    staff.password = newPassword;
    staff.refreshTokenHash = null;
    await staff.save();
    logActivity(req, ACTIVITY_ACTIONS.RESET_PASSWORD, {
      targetType: "staff",
      targetId: staff._id,
      staffId: staff.staff_id,
      name: `${staff.first_name} ${staff.last_name}`,
    });

    return res.status(200).json({
      message: `Password renewed for staff ID ${staff.staff_id}.`,
    });
  } catch (error) {
    if (error.name === "ValidationError") {
      return res.status(400).json({ message: error.message });
    }
    console.error("Staff password renewal failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to renew the staff password." });
  }
});

userRouter.put("/staff/:id", async (req, res) => {
  if (!isAdminRequest(req, res)) return;
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: "Invalid staff record ID." });
  }

  const updates = {};
  for (const field of EDITABLE_STAFF_FIELDS) {
    if (
      field === "ethnicity" &&
      (typeof req.body?.[field] !== "string" || !req.body[field].trim())
    ) {
      continue;
    }
    if (typeof req.body?.[field] !== "string" || !req.body[field].trim()) {
      return res.status(400).json({
        message: `${field.replaceAll("_", " ")} is required.`,
      });
    }
    updates[field] = req.body[field].trim();
  }

  if (!isValidStaffStatus(updates.staff_position)) {
    return res.status(400).json({
      message: "Status is required and cannot exceed 64 characters.",
    });
  }

  updates.email = updates.email.toLowerCase();
  updates.username = updates.username.toLowerCase();

  try {
    const previousStaff = await StaffUser.findById(req.params.id)
      .select(EDITABLE_STAFF_FIELDS.join(" "))
      .lean();
    const staff = await StaffUser.findByIdAndUpdate(
      req.params.id,
      { $set: updates },
      { new: true, runValidators: true },
    )
      .select(
        "first_name last_name gender nationality phone_number email address ethnicity marital_status staff_id qualification subject_taught department section employment_type start_date username staff_position profile_image assigned_classes assigned_subjects",
      )
      .lean();

    if (!staff) {
      return res.status(404).json({ message: "Staff member was not found." });
    }
    logStaffChanges(req, previousStaff, staff);

    return res.status(200).json({
      message: "Staff details updated successfully.",
      staff,
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({
        message: "The staff ID, username, or email is already in use.",
      });
    }
    if (error.name === "ValidationError" || error.name === "CastError") {
      return res.status(400).json({ message: error.message });
    }
    console.error("Staff update failed:", error.message);
    return res.status(500).json({ message: "Unable to update staff details." });
  }
});

userRouter.get("/students", async (req, res) => {
  if (!isAdminRequest(req, res)) return;

  try {
    const students = await StudentUser.find()
      .select(
        "student_id username first_name last_name gender nationality ethnicity date_of_birth phone_number religion previous_school section class leadership_position enrollment_date guardian_name guardian_phone guardian_email guardian_address status leftAt accessExpiresAt previousStudentRecord",
      )
      .sort({ last_name: 1, first_name: 1 })
      .lean();

    return res.status(200).json(students);
  } catch (error) {
    console.error("Student list retrieval failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to retrieve student records." });
  }
});

userRouter.put("/students/:studentId/password", async (req, res) => {
  if (!isAdminRequest(req, res)) return;

  const studentId =
    typeof req.params.studentId === "string" ? req.params.studentId.trim() : "";
  const { newPassword } = req.body ?? {};
  if (!studentId) {
    return res.status(400).json({ message: "Student ID is required." });
  }
  if (
    typeof newPassword !== "string" ||
    newPassword.length < 9 ||
    newPassword.length > 128
  ) {
    return res.status(400).json({
      message: "Password must be between 9 and 128 characters.",
    });
  }

  try {
    const student = await StudentUser.findOne({ student_id: studentId }).select(
      "+refreshTokenHash",
    );
    if (!student) {
      return res.status(404).json({ message: "Student was not found." });
    }

    student.password = newPassword;
    student.mustChangePassword = true;
    student.refreshTokenHash = null;
    await student.save();
    logActivity(req, ACTIVITY_ACTIONS.RESET_PASSWORD, {
      targetType: "student",
      targetId: student._id,
      studentId: student.student_id,
      name: `${student.first_name} ${student.last_name}`,
    });

    return res.status(200).json({
      message: `Password renewed for student ID ${student.student_id}.`,
    });
  } catch (error) {
    if (error.name === "ValidationError") {
      return res.status(400).json({ message: error.message });
    }
    console.error("Student password renewal failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to renew the student password." });
  }
});

userRouter.put("/students/:id", async (req, res) => {
  if (!isAdminRequest(req, res)) return;
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ message: "Invalid student record ID." });
  }

  const editableFields = [
    "first_name",
    "last_name",
    "date_of_birth",
    "nationality",
    "phone_number",
    "ethnicity",
    "religion",
    "previous_school",
    "gender",
    "section",
    "class",
    "enrollment_date",
    "guardian_name",
    "guardian_phone",
    "guardian_address",
  ];
  const updates = {};
  for (const field of editableFields) {
    if (typeof req.body?.[field] !== "string" || !req.body[field].trim()) {
      return res.status(400).json({
        message: `${field.replaceAll("_", " ")} is required.`,
      });
    }
    updates[field] = req.body[field].trim();
  }

  if (req.body?.leadership_position !== undefined) {
    const leadershipPosition = req.body.leadership_position;
    if (
      typeof leadershipPosition !== "string" ||
      (leadershipPosition !== "" &&
        !STUDENT_LEADERSHIP_POSITIONS.includes(leadershipPosition))
    ) {
      return res.status(400).json({
        message: "Student leadership position is invalid.",
      });
    }
    updates.leadership_position = leadershipPosition;
  }

  if (!["Junior", "Senior"].includes(updates.section)) {
    return res.status(400).json({
      message: "Section must be Junior or Senior.",
    });
  }

  if (
    req.body.status !== undefined &&
    req.body.status !== "" &&
    !["Active", "Suspended", "Transferred", "Graduated"].includes(req.body.status)
  ) {
    return res.status(400).json({ message: "Student status is invalid." });
  }

  const unset = {};
  if (typeof req.body.guardian_email === "string" && req.body.guardian_email.trim()) {
    updates.guardian_email = req.body.guardian_email.trim().toLowerCase();
  } else {
    unset.guardian_email = "";
  }
  if (req.body.status) {
    updates.status = req.body.status;
  } else {
    unset.status = "";
  }

  try {
    const previousStudent = await StudentUser.findById(req.params.id)
      .select(STUDENT_RECORD_FIELDS.join(" "))
      .lean();
    if (!previousStudent) {
      return res.status(404).json({ message: "Student was not found." });
    }

    // Class changes go through Move student so they are kept in the class
    // history, and Graduated is set only by end-of-year promotion.
    if (
      updates.class !== previousStudent.class ||
      updates.section !== previousStudent.section
    ) {
      return res.status(400).json({
        message:
          "Use Move student to change a student's class, so the change is kept in their class history.",
      });
    }
    const previousStatus = previousStudent.status || "Active";
    const nextStatus = updates.status || "Active";
    if (
      (nextStatus === "Graduated") !== (previousStatus === "Graduated")
    ) {
      return res.status(400).json({
        message:
          "Graduation is recorded by end-of-year promotion and cannot be changed here.",
      });
    }
    const isLeaving = nextStatus === "Transferred" && previousStatus !== "Transferred";
    const isReturning = previousStatus === "Transferred" && nextStatus !== "Transferred";
    const statusChangedAt = new Date();
    if (isLeaving) {
      updates.leftAt = statusChangedAt;
      updates.accessExpiresAt = getAlumniAccessExpiry(statusChangedAt);
    }
    if (isReturning) {
      updates.leftAt = null;
      updates.accessExpiresAt = null;
    }

    const student = await StudentUser.findByIdAndUpdate(
      req.params.id,
      { $set: updates, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
      { new: true, runValidators: true },
    )
      .select(
        "student_id username first_name last_name gender nationality ethnicity date_of_birth phone_number religion previous_school section class leadership_position enrollment_date guardian_name guardian_phone guardian_email guardian_address status",
      )
      .lean();

    if (!student) {
      return res.status(404).json({ message: "Student was not found." });
    }
    if (isLeaving) {
      await closeEnrolment(previousStudent, {
        endReason: "left",
        endDate: statusChangedAt,
        performedBy: getAdminId(req),
      });
    }
    if (isReturning) {
      await recordEnrolmentStart(student, {
        startDate: statusChangedAt,
        performedBy: getAdminId(req),
        note: "Returned to the school.",
      });
    }
    logStudentChanges(req, previousStudent, student);

    return res.status(200).json({
      message: "Student details updated successfully.",
      student,
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({
        message: "The student ID or username is already in use.",
      });
    }
    if (error.name === "ValidationError" || error.name === "CastError") {
      return res.status(400).json({ message: error.message });
    }
    console.error("Student update failed:", error.message);
    return res.status(500).json({ message: "Unable to update student details." });
  }
});

userRouter.get("/staff/:staffId/assignments", async (req, res) => {
  if (!isAdminRequest(req, res)) return;

  try {
    const staff = await StaffUser.findOne({ staff_id: req.params.staffId })
      .select(
      "first_name last_name staff_id department staff_position assigned_block subject_taught assigned_subjects assigned_classes class_subject_assignments",
      )
      .lean();
    if (!staff) {
      return res.status(404).json({ message: "Staff member was not found." });
    }

    const classrooms = await ClassRoom.find({ status: "Active" })
      .select("name section program stream_number class_teacher")
      .populate("class_teacher", "staff_id first_name last_name")
      .sort({ name: 1 })
      .lean();
    const subjects = (await Subject.find({ isActive: true })
      .sort({ section: 1, name: 1 })
      .lean()).map(getSubjectAvailabilityData);

    return res.status(200).json({
      staff: {
        ...staff,
        subject_taught:
          LEGACY_SUBJECT_NAMES[staff.subject_taught] ?? staff.subject_taught,
        assigned_subjects: (staff.assigned_subjects ?? []).map(
          (subject) => LEGACY_SUBJECT_NAMES[subject] ?? subject,
        ),
        class_subject_assignments: (staff.class_subject_assignments ?? []).map(
          (assignment) => ({
            className: assignment.className,
            subjects: assignment.subjects.map(
              (subject) => LEGACY_SUBJECT_NAMES[subject] ?? subject,
            ),
          }),
        ),
      },
      subjects,
      classes: classrooms.map((classroom) => ({
        name: classroom.name,
        section: classroom.section,
        program: classroom.program,
        stream_number: classroom.stream_number,
        classTeacher: classroom.class_teacher
          ? {
              staffId: classroom.class_teacher.staff_id,
              name: `${classroom.class_teacher.first_name} ${classroom.class_teacher.last_name}`,
            }
          : null,
      })),
      classTeacherClasses: classrooms
        .filter(
          (classroom) =>
            String(classroom.class_teacher?._id) === String(staff._id),
        )
        .map((classroom) => classroom.name),
    });
  } catch (error) {
    console.error("Staff assignment retrieval failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to retrieve staff assignments." });
  }
});

userRouter.put("/staff/:staffId/assignments", async (req, res) => {
  if (!isAdminRequest(req, res)) return;

  const {
    assignedClasses,
    assignedSubjects,
    classSubjectAssignments,
    classTeacherClasses,
    staffPosition,
    assignedBlock,
  } = req.body ?? {};
  const isStringArray = (value) =>
    Array.isArray(value) &&
    value.every((item) => typeof item === "string" && item.trim());

  if (
    !isStringArray(assignedClasses) ||
    !isStringArray(assignedSubjects) ||
    !Array.isArray(classSubjectAssignments) ||
    classSubjectAssignments.some(
      (assignment) =>
        !assignment ||
        typeof assignment.className !== "string" ||
        !assignment.className.trim() ||
        !isStringArray(assignment.subjects),
    ) ||
    !isStringArray(classTeacherClasses) ||
    !isValidStaffStatus(staffPosition) ||
    (staffPosition === "H.O.B" && !SCHOOL_BLOCKS.includes(assignedBlock)) ||
    (staffPosition !== "H.O.B" &&
      assignedBlock !== undefined &&
      assignedBlock !== null &&
      assignedBlock !== "")
  ) {
    return res.status(400).json({
      message: "Provide a valid status, classes, subjects, and class-teacher classes.",
    });
  }

  const normalizedClasses = [...new Set(assignedClasses.map((item) => item.trim()))];
  const normalizedTeacherClasses = [
    ...new Set(classTeacherClasses.map((item) => item.trim())),
  ];
  const normalizedSubjects = [...new Set(assignedSubjects.map((item) => item.trim()))];
  const normalizedClassSubjectAssignments = classSubjectAssignments.map(
    (assignment) => ({
      className: assignment.className.trim(),
      subjects: [...new Set(assignment.subjects.map((subject) => subject.trim()))],
    }),
  );
  const classSubjectClassNames = normalizedClassSubjectAssignments.map(
    (assignment) => assignment.className,
  );
  if (
    new Set(classSubjectClassNames).size !== classSubjectClassNames.length ||
    classSubjectClassNames.length !== normalizedClasses.length ||
    normalizedClasses.some((className) => !classSubjectClassNames.includes(className)) ||
    normalizedClassSubjectAssignments.some((assignment) => !assignment.subjects.length)
  ) {
    return res.status(400).json({
      message: "Choose at least one subject for each assigned teaching class.",
    });
  }
  if (
    normalizedClassSubjectAssignments.some(
      (assignment) =>
        new Set(assignment.subjects).size !== assignment.subjects.length ||
        assignment.subjects.some((subject) => !normalizedSubjects.includes(subject)),
    )
  ) {
    return res.status(400).json({
      message: "Class subject selections must come from the assigned subject list.",
    });
  }

  try {
    const staff = await StaffUser.findOne({ staff_id: req.params.staffId });
    if (!staff) {
      return res.status(404).json({ message: "Staff member was not found." });
    }

    const requiredClassNames = [
      ...new Set([...normalizedClasses, ...normalizedTeacherClasses]),
    ];
    const classrooms = requiredClassNames.length
      ? await ClassRoom.find({
          name: { $in: requiredClassNames },
          status: "Active",
        })
          .select("name section program stream_number class_teacher")
          .populate("class_teacher", "staff_id first_name last_name")
          .lean()
      : [];
    if (classrooms.length !== requiredClassNames.length) {
      return res.status(400).json({
        message: "One or more selected classes are unavailable or inactive.",
      });
    }

    const subjects = normalizedSubjects.length
      ? await Subject.find({
          name: { $in: normalizedSubjects },
          isActive: true,
        }).lean()
      : [];
    const subjectsByName = new Map(
      normalizedSubjects.map((name) => [
        name,
        subjects.filter((subject) => subject.name === name),
      ]),
    );
    if ([...subjectsByName.values()].some((matches) => !matches.length)) {
      return res.status(400).json({
        message: "One or more selected subjects are invalid.",
      });
    }

    const unavailableAssignment = normalizedClassSubjectAssignments.find(
      (assignment) => {
        const classroom = classrooms.find(
          (item) => item.name === assignment.className,
        );
        return assignment.subjects.some(
          (name) =>
            !subjectsByName
              .get(name)
              ?.some((subject) =>
                isSubjectAvailableForClass(subject, classroom),
              ),
        );
      },
    );
    if (unavailableAssignment) {
      return res.status(400).json({
        message: `One or more selected subjects are not available for ${unavailableAssignment.className}.`,
      });
    }

    const teacherClasses = new Set(normalizedTeacherClasses);
    const conflictingClass = classrooms.find(
      (classroom) =>
        teacherClasses.has(classroom.name) &&
        classroom.class_teacher &&
        String(classroom.class_teacher._id) !== String(staff._id),
    );
    if (conflictingClass) {
      const currentTeacher = conflictingClass.class_teacher;
      return res.status(409).json({
        message: `${conflictingClass.name} is already assigned to ${currentTeacher.first_name} ${currentTeacher.last_name} as class teacher.`,
      });
    }

    const classTeacherOperations = classrooms
      .filter((classroom) => teacherClasses.has(classroom.name))
      .map((classroom) => ({
        updateOne: {
          filter: {
            _id: classroom._id,
            $or: [
              { class_teacher: { $exists: false } },
              { class_teacher: null },
              { class_teacher: staff._id },
            ],
          },
          update: { $set: { class_teacher: staff._id } },
        },
      }));

    if (classTeacherOperations.length) {
      const assignmentResult = await ClassRoom.bulkWrite(classTeacherOperations);
      if (assignmentResult.matchedCount !== classTeacherOperations.length) {
        return res.status(409).json({
          message:
            "One or more classes have been assigned to another class teacher. Reload the assignments and try again.",
        });
      }
    }

    await ClassRoom.updateMany(
      {
        class_teacher: staff._id,
        status: "Active",
        name: { $nin: normalizedTeacherClasses },
      },
      { $unset: { class_teacher: "" } },
    );
    const previousAssignments = {
      assigned_classes: [...(staff.assigned_classes ?? [])],
      assigned_subjects: [...(staff.assigned_subjects ?? [])],
      class_subject_assignments: (staff.class_subject_assignments ?? []).map(
        (assignment) => ({
          className: assignment.className,
          subjects: [...assignment.subjects],
        }),
      ),
      staff_position: staff.staff_position,
      assigned_block: staff.assigned_block,
    };
    staff.assigned_classes = normalizedClasses;
    staff.assigned_subjects = normalizedSubjects;
    staff.class_subject_assignments = normalizedClassSubjectAssignments;
    staff.staff_position = staffPosition;
    if (staffPosition === "H.O.B") {
      staff.assigned_block = assignedBlock;
    } else {
      staff.assigned_block = undefined;
    }
    await staff.save();
    logStaffAssignmentChanges(req, previousAssignments, staff);

    return res.status(200).json({
      message: "Staff assignments updated successfully.",
      staff: {
        staff_id: staff.staff_id,
        assigned_classes: staff.assigned_classes,
        assigned_subjects: staff.assigned_subjects,
        class_subject_assignments: staff.class_subject_assignments,
        staff_position: staff.staff_position,
        assigned_block: staff.assigned_block,
      },
    });
  } catch (error) {
    if (error.name === "ValidationError" || error.name === "CastError") {
      return res.status(400).json({ message: error.message });
    }
    console.error("Staff assignment update failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to update staff assignments." });
  }
});

userRouter.post("/staff/register", staffRegister);

userRouter.post("/students/register", studentRegister);

userRouter.post("/students/:studentId/guardian-access", async (req, res) => {
  if (!isAdminRequest(req, res)) return;
  if (!mongoose.isValidObjectId(req.params.studentId)) {
    return res.status(400).json({ message: "A valid student is required." });
  }

  try {
    const guardianAccess = await provisionGuardianAccess(req.params.studentId);
    logActivity(req, ACTIVITY_ACTIONS.GRANT_GUARDIAN_ACCESS, {
      targetType: "student",
      targetId: req.params.studentId,
      guardianUsername: guardianAccess?.username,
    });
    return res.status(200).json({ guardianAccess });
  } catch (error) {
    if (error.statusCode === 404) {
      return res.status(404).json({ message: error.message });
    }
    if (error.statusCode === 409) {
      return res.status(409).json({ message: error.message });
    }
    if (error.code === 11000) {
      return res.status(409).json({
        message:
          "A guardian account with these details already exists. Review the guardian email and existing account.",
      });
    }
    if (error.name === "ValidationError" || error.name === "CastError") {
      return res.status(400).json({ message: error.message });
    }
    console.error("Guardian access provisioning failed:", error.message);
    return res.status(500).json({
      message: "Unable to provision guardian portal access.",
    });
  }
});

userRouter.post(
  "/students/:studentId/guardian-password-reset",
  async (req, res) => {
    if (!isAdminRequest(req, res)) return;
    if (!mongoose.isValidObjectId(req.params.studentId)) {
      return res.status(400).json({ message: "A valid student is required." });
    }

    try {
      const reset = await resetGuardianPassword(req.params.studentId);
      logActivity(req, ACTIVITY_ACTIONS.RESET_PASSWORD, {
        targetType: "guardian",
        targetId: reset.guardianId,
        name: reset.fullName,
        guardianUsername: reset.username,
        studentId: req.params.studentId,
        studentName: reset.studentName,
      });
      return res.status(200).json({
        message: `Guardian password reset for ${reset.username}.`,
        guardianReset: {
          username: reset.username,
          fullName: reset.fullName,
          temporaryPassword: reset.temporaryPassword,
          studentName: reset.studentName,
        },
      });
    } catch (error) {
      if (error.statusCode === 404) {
        return res.status(404).json({ message: error.message });
      }
      console.error("Guardian password reset failed:", error.message);
      return res
        .status(500)
        .json({ message: "Unable to reset the guardian password." });
    }
  },
);

userRouter.post("/login", async (req, res) => {
  const { role, password } = req.body;
  const identifier = req.body.username ?? req.body.email;
  const normalizedRole =
    typeof role === "string" ? role.trim().toLowerCase() : "";
  const normalizedIdentifier =
    typeof identifier === "string" ? identifier.trim().toLowerCase() : "";

  if (
    !normalizedRole ||
    !normalizedIdentifier ||
    typeof password !== "string"
  ) {
    return res.status(400).json({
      message: "Role, username or email, and password are required.",
    });
  }

  const userModel =
    normalizedRole === "admin"
      ? AdminUser
      : normalizedRole === "teacher"
        ? StaffUser
        : normalizedRole === "student"
          ? StudentUser
          : normalizedRole === "guardian"
            ? GuardianUser
          : null;

  if (!userModel) {
    return res
      .status(400)
      .json({ message: "Role must be admin, teacher, student, or guardian." });
  }

  try {
    const userQuery =
      normalizedRole === "teacher"
        ? {
            $or: [
              { username: normalizedIdentifier },
              { email: normalizedIdentifier },
            ],
          }
        : normalizedRole === "guardian"
          ? {
              $or: [
                { username: normalizedIdentifier },
                { email: normalizedIdentifier },
              ],
            }
          : { username: normalizedIdentifier };
    const user = await userModel.findOne(userQuery).select("+password");

    if (!user || !(await bcrypt.compare(password, user.password))) {
      logActivity(
        req,
        ACTIVITY_ACTIONS.LOGIN_FAILED,
        {
          attemptedIdentifier: normalizedIdentifier,
          attemptedRole: normalizedRole,
          reason: user ? "incorrect_password" : "unknown_account",
          ...(user ? { accountId: user._id } : {}),
        },
        { user: null },
      );
      return res
        .status(401)
        .json({ message: "Invalid username/email or password." });
    }

    if (normalizedRole === "student" && !hasStudentPortalAccess(user)) {
      logActivity(
        req,
        ACTIVITY_ACTIONS.LOGIN_FAILED,
        {
          attemptedIdentifier: normalizedIdentifier,
          attemptedRole: normalizedRole,
          reason: "access_expired",
          accountId: user._id,
        },
        { user: null },
      );
      return res.status(403).json({
        message:
          "Your access to the student portal has ended. Please contact the school office.",
        code: "STUDENT_ACCESS_EXPIRED",
      });
    }

    const accessToken = generateAccessToken(user);
    const refreshToken = await generateRefreshToken(user);
    res.cookie(REFRESH_TOKEN_COOKIE_NAME, refreshToken, {
      ...getRefreshTokenCookieOptions(),
      maxAge: REFRESH_TOKEN_TTL_MS,
    });
    logActivity(
      req,
      ACTIVITY_ACTIONS.LOGIN,
      { identifier: normalizedIdentifier },
      { user: { id: user._id, role: user.role, username: user.username } },
    );

    return res.status(200).json({
      message: "Login successful.",
      accessToken,
      user: {
        id: user._id,
        username: user.username,
        role: user.role,
        mustChangePassword: Boolean(user.mustChangePassword),
        ...(normalizedRole === "student" && isFormerStudent(user)
          ? { readOnly: true, accessExpiresAt: user.accessExpiresAt }
          : {}),
      },
    });
  } catch (error) {
    console.error("Login failed:", error.message);
    return res.status(500).json({ message: "Unable to log in right now." });
  }
});

userRouter.post("/refresh", async (req, res) => {
  const refreshToken = req.cookies?.[REFRESH_TOKEN_COOKIE_NAME];
  if (!refreshToken) {
    clearRefreshTokenCookie(res);
    return res.status(401).json({ message: "Please sign in again." });
  }

  let claims;
  try {
    claims = verifyRefreshToken(refreshToken);
  } catch {
    clearRefreshTokenCookie(res);
    return res.status(401).json({ message: "Please sign in again." });
  }

  const userModel = getUserModelForRole(claims.role);
  if (!userModel || typeof claims.id !== "string") {
    clearRefreshTokenCookie(res);
    return res.status(401).json({ message: "Please sign in again." });
  }

  try {
    const user = await userModel
      .findById(claims.id)
      .select("+refreshTokenHash");
    if (
      !user ||
      user.role !== claims.role ||
      !matchesRefreshTokenHash(refreshToken, user.refreshTokenHash)
    ) {
      clearRefreshTokenCookie(res);
      return res.status(401).json({ message: "Please sign in again." });
    }

    return res.status(200).json({ accessToken: generateAccessToken(user) });
  } catch (error) {
    console.error("Access token refresh failed:", error.message);
    return res
      .status(500)
      .json({ message: "Unable to refresh your session right now." });
  }
});

userRouter.post("/logout", async (req, res) => {
  const refreshToken = req.cookies?.[REFRESH_TOKEN_COOKIE_NAME];
  let claims;
  let verifiedRefreshToken = false;

  try {
    if (refreshToken) {
      claims = verifyRefreshToken(refreshToken);
      verifiedRefreshToken = true;
    }
  } catch {
    claims = null;
  }

  if (!claims) {
    try {
      claims = isAuthentic(req);
    } catch {
      claims = null;
    }
  }

  clearRefreshTokenCookie(res);
  if (!claims || typeof claims.id !== "string") {
    return res.status(200).json({ message: "Logout successful." });
  }

  const userModel = getUserModelForRole(claims.role);
  if (!userModel) {
    return res.status(200).json({ message: "Logout successful." });
  }

  try {
    const user = await userModel
      .findById(claims.id)
      .select("+refreshTokenHash");
    if (
      user &&
      (!verifiedRefreshToken ||
        matchesRefreshTokenHash(refreshToken, user.refreshTokenHash))
    ) {
      user.refreshTokenHash = null;
      await user.save();
    }
    if (user) {
      logActivity(
        req,
        ACTIVITY_ACTIONS.LOGOUT,
        {},
        { user: { id: user._id, role: user.role, username: user.username } },
      );
    }

    return res.status(200).json({
      message: "Logout successful. The refresh token has been revoked.",
    });
  } catch (error) {
    console.error("Logout failed:", error.message);
    return res.status(500).json({ message: "Unable to log out right now." });
  }
});



export default userRouter;
