import axios from "./apiClient.js";

const API_URL = import.meta.env.VITE_API_URL || "/api";

const getAdminConfig = () => {
  const accessToken = localStorage.getItem("accessToken");
  if (!accessToken) {
    throw new Error("Please sign in as an admin to manage user records.");
  }
  return { headers: { Authorization: `Bearer ${accessToken}` } };
};

const getErrorMessage = (error, fallbackMessage) =>
  error.response?.data?.message || error.message || fallbackMessage;

export const getAdminStaff = async () => {
  try {
    const response = await axios.get(`${API_URL}/users/staff`, getAdminConfig());
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to retrieve staff records."),
      { cause: error },
    );
  }
};

export const updateAdminStaff = async (staffId, staff) => {
  try {
    const response = await axios.put(
      `${API_URL}/users/staff/${encodeURIComponent(staffId)}`,
      staff,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to update staff details."),
      { cause: error },
    );
  }
};

export const resetAdminStaffPassword = async (staffId, newPassword) => {
  try {
    const response = await axios.put(
      `${API_URL}/users/staff/${encodeURIComponent(staffId)}/password`,
      { newPassword },
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to renew the staff password."),
      { cause: error },
    );
  }
};

export const resetAdminStudentPassword = async (studentId, newPassword) => {
  try {
    const response = await axios.put(
      `${API_URL}/users/students/${encodeURIComponent(studentId)}/password`,
      { newPassword },
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to renew the student password."),
      { cause: error },
    );
  }
};

export const getAdminStudents = async () => {
  try {
    const response = await axios.get(
      `${API_URL}/users/students`,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to retrieve student records."),
      { cause: error },
    );
  }
};

export const updateAdminStudent = async (studentId, student) => {
  try {
    const response = await axios.put(
      `${API_URL}/users/students/${encodeURIComponent(studentId)}`,
      student,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to update student details."),
      { cause: error },
    );
  }
};

export const getStaffAssignments = async (staffId) => {
  try {
    const response = await axios.get(
      `${API_URL}/users/staff/${encodeURIComponent(staffId)}/assignments`,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to retrieve staff assignments."),
      { cause: error },
    );
  }
};

export const updateStaffAssignments = async (staffId, assignments) => {
  try {
    const response = await axios.put(
      `${API_URL}/users/staff/${encodeURIComponent(staffId)}/assignments`,
      assignments,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to update staff assignments."),
      { cause: error },
    );
  }
};

export const registerStaff = async (staff) => {
  try {
    const response = await axios.post(
      `${API_URL}/users/staff/register`,
      staff,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to register staff."),
      { cause: error },
    );
  }
};

export const registerStudent = async (student) => {
  try {
    const response = await axios.post(
      `${API_URL}/users/students/register`,
      student,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to register student."),
      { cause: error },
    );
  }
};

export const provisionStudentGuardianAccess = async (studentId) => {
  try {
    const response = await axios.post(
      `${API_URL}/users/students/${encodeURIComponent(studentId)}/guardian-access`,
      {},
      getAdminConfig(),
    );
    return response.data.guardianAccess;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to provision guardian portal access."),
      { cause: error },
    );
  }
};

export const resetStudentGuardianPassword = async (studentId) => {
  try {
    const response = await axios.post(
      `${API_URL}/users/students/${encodeURIComponent(studentId)}/guardian-password-reset`,
      {},
      getAdminConfig(),
    );
    return response.data.guardianReset;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to reset the guardian password."),
      { cause: error },
    );
  }
};

export const getTermDates = async () => {
  try {
    const response = await axios.get(
      `${API_URL}/academic-calendar/years`,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(getErrorMessage(error, "Unable to load term dates."), {
      cause: error,
    });
  }
};

/**
 * Saves a year's term dates. If saved attendance would fall outside the new
 * terms, the error has `code` "ATTENDANCE_OUTSIDE_TERMS" plus `count` and
 * `examples`; save again with `confirmAttendanceOutsideTerms` to go ahead.
 */
export const saveTermDates = async (
  startYear,
  terms,
  { confirmAttendanceOutsideTerms = false } = {},
) => {
  try {
    const response = await axios.put(
      `${API_URL}/academic-calendar/years/${encodeURIComponent(startYear)}`,
      { terms, confirmAttendanceOutsideTerms },
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    const data = error.response?.data;
    const requestError = new Error(
      getErrorMessage(error, "Unable to save the term dates."),
      { cause: error },
    );
    if (data?.code) {
      requestError.code = data.code;
      requestError.count = data.count;
      requestError.examples = data.examples ?? [];
    }
    throw requestError;
  }
};

export const deleteTermDates = async (startYear) => {
  try {
    const response = await axios.delete(
      `${API_URL}/academic-calendar/years/${encodeURIComponent(startYear)}`,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to remove the term dates."),
      { cause: error },
    );
  }
};

export const getSystemStatus = async () => {
  try {
    const response = await axios.get(
      `${API_URL}/admin/system-status`,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to retrieve system status."),
      { cause: error },
    );
  }
};

export const getAdminProfile = async () => {
  try {
    const response = await axios.get(
      `${API_URL}/users/admin/profile`,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to retrieve admin profile."),
      { cause: error },
    );
  }
};

export const getPublicAdminProfile = async () => {
  try {
    const response = await axios.get(`${API_URL}/users/admin/public-profile`);
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to retrieve admin profile."),
      { cause: error },
    );
  }
};

export const getAdminDashboardOverview = async () => {
  try {
    const response = await axios.get(
      `${API_URL}/users/admin/dashboard-overview`,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to retrieve dashboard overview."),
      { cause: error },
    );
  }
};

export const updateAdminProfile = async (profile) => {
  try {
    const response = await axios.put(
      `${API_URL}/users/admin/profile`,
      profile,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to update admin profile."),
      { cause: error },
    );
  }
};

export const getAcademicClasses = async () => {
  try {
    const response = await axios.get(
      `${API_URL}/academics/classes`,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to retrieve classes."),
      { cause: error },
    );
  }
};

export const createAcademicClass = async (classroom) => {
  try {
    const response = await axios.post(
      `${API_URL}/academics/classes`,
      classroom,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to create the class."),
      { cause: error },
    );
  }
};

export const getAdminCalendarEvents = async () => {
  try {
    const response = await axios.get(
      `${API_URL}/calendar/events`,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to retrieve calendar events."),
      { cause: error },
    );
  }
};

export const createAdminCalendarEvent = async (event) => {
  try {
    const response = await axios.post(
      `${API_URL}/calendar/events`,
      event,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to publish the calendar event."),
      { cause: error },
    );
  }
};

export const updateAdminCalendarEvent = async (eventId, event) => {
  try {
    const response = await axios.put(
      `${API_URL}/calendar/events/${encodeURIComponent(eventId)}`,
      event,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to update the calendar event."),
      { cause: error },
    );
  }
};

export const deleteAdminCalendarEvent = async (eventId) => {
  try {
    const response = await axios.delete(
      `${API_URL}/calendar/events/${encodeURIComponent(eventId)}`,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to delete the calendar event."),
      { cause: error },
    );
  }
};

export const getAcademicSubjects = async () => {
  try {
    const response = await axios.get(
      `${API_URL}/academics/subjects`,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to retrieve subjects."),
      { cause: error },
    );
  }
};

export const createAcademicSubject = async (subject) => {
  try {
    const response = await axios.post(
      `${API_URL}/academics/subjects`,
      subject,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to add the subject."),
      { cause: error },
    );
  }
};

export const deleteAcademicSubject = async (subjectId) => {
  try {
    const response = await axios.delete(
      `${API_URL}/academics/subjects/${encodeURIComponent(subjectId)}`,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to delete the subject."),
      { cause: error },
    );
  }
};

export const getAcademicExams = async () => {
  try {
    const response = await axios.get(
      `${API_URL}/academics/exams`,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to retrieve exams."),
      { cause: error },
    );
  }
};

export const createAcademicExam = async (exam) => {
  try {
    const response = await axios.post(
      `${API_URL}/academics/exams`,
      exam,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to create the exam."),
      { cause: error },
    );
  }
};

export const getAdminResultOptions = async () => {
  try {
    const response = await axios.get(
      `${API_URL}/academics/results/admin/options`,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to retrieve result selections."),
      { cause: error },
    );
  }
};

export const getAdminResultsForPublishing = async (filters) => {
  try {
    const response = await axios.get(`${API_URL}/academics/results/admin`, {
      ...getAdminConfig(),
      params: filters,
    });
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to retrieve results for publishing."),
      { cause: error },
    );
  }
};

export const getAdminClassResults = async (filters) => {
  try {
    const response = await axios.get(
      `${API_URL}/academics/results/admin/students`,
      { ...getAdminConfig(), params: filters },
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to retrieve the students' results."),
      { cause: error },
    );
  }
};

export const getAdminResultEntryWindow = async (filters) => {
  try {
    const response = await axios.get(`${API_URL}/academics/results/entry-window`, {
      ...getAdminConfig(),
      params: filters,
    });
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to retrieve marks-entry access."),
      { cause: error },
    );
  }
};

export const updateAdminResultEntryWindow = async (settings) => {
  try {
    const response = await axios.put(
      `${API_URL}/academics/results/entry-window`,
      settings,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to update marks-entry access."),
      { cause: error },
    );
  }
};

export const publishAdminResults = async (resultSelection) => {
  try {
    const response = await axios.post(
      `${API_URL}/academics/results/admin/publish`,
      resultSelection,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to publish results."),
      { cause: error },
    );
  }
};

export const publishAllAdminResults = async (termSelection) => {
  try {
    const response = await axios.post(
      `${API_URL}/academics/results/admin/publish-all`,
      termSelection,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to publish all results."),
      { cause: error },
    );
  }
};

export const getActivityLogs = async (filters = {}) => {
  const params = Object.fromEntries(
    Object.entries(filters).filter(
      ([, value]) => value !== undefined && value !== null && value !== "",
    ),
  );
  try {
    const response = await axios.get(`${API_URL}/admin/activity-logs`, {
      ...getAdminConfig(),
      params,
    });
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to retrieve activity logs."),
      { cause: error },
    );
  }
};

export const getActivityLogActions = async () => {
  try {
    const response = await axios.get(
      `${API_URL}/admin/activity-logs/actions`,
      getAdminConfig(),
    );
    return response.data;
  } catch (error) {
    throw new Error(
      getErrorMessage(error, "Unable to retrieve activity log actions."),
      { cause: error },
    );
  }
};

const enrolmentRequest = async (method, path, body, fallbackMessage) => {
  try {
    const config = getAdminConfig();
    const url = `${API_URL}/enrolment${path}`;
    const response =
      method === "get"
        ? await axios.get(url, config)
        : await axios.post(url, body ?? {}, config);
    return response.data;
  } catch (error) {
    const wrapped = new Error(getErrorMessage(error, fallbackMessage), {
      cause: error,
    });
    wrapped.code = error.response?.data?.code;
    throw wrapped;
  }
};

export const getStudentClassHistory = (studentId) =>
  enrolmentRequest(
    "get",
    `/students/${encodeURIComponent(studentId)}/history`,
    null,
    "Unable to load the class history.",
  );

export const moveStudentToClass = (studentId, move) =>
  enrolmentRequest(
    "post",
    `/students/${encodeURIComponent(studentId)}/move`,
    move,
    "Unable to move the student.",
  );

export const admitStudentToSenior = (studentId, admission) =>
  enrolmentRequest(
    "post",
    `/students/${encodeURIComponent(studentId)}/admit-senior`,
    admission,
    "Unable to admit the student to the Senior school.",
  );

export const getPromotionPreview = () =>
  enrolmentRequest("get", "/promotion", null, "Unable to load the promotion list.");

export const applyPromotion = (decisions, confirmLate = false) =>
  enrolmentRequest(
    "post",
    "/promotion",
    { decisions, confirmLate },
    "Unable to promote students.",
  );

export const getPromotionRuns = () =>
  enrolmentRequest("get", "/promotion/runs", null, "Unable to load past promotions.");

export const undoPromotion = (runId) =>
  enrolmentRequest(
    "post",
    `/promotion/runs/${encodeURIComponent(runId)}/undo`,
    null,
    "Unable to undo the promotion.",
  );
