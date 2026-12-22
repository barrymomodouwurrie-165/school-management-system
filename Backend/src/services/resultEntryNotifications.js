import { randomUUID } from "node:crypto";
import Announcement from "../models/announcement.js";
import ResultEntryWindow from "../models/resultEntryWindow.js";

/** "Grade 9" or "Grades 7, 8 and 12"; "all grades" for an empty list. */
export const describeGrades = (grades = []) => {
  if (!grades.length) return "all grades";
  const sorted = [...grades].sort((first, second) => first - second);
  const list =
    sorted.length === 1
      ? `${sorted[0]}`
      : `${sorted.slice(0, -1).join(", ")} and ${sorted[sorted.length - 1]}`;
  return `Grade${sorted.length === 1 ? "" : "s"} ${list}`;
};

/** " (Grade 9 only)" for announcements; empty when every grade is included. */
export const formatGrades = (grades = []) =>
  grades.length ? ` (${describeGrades(grades)} only)` : "";

const formatDeadline = (deadlineAt) =>
  new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(new Date(deadlineAt));

export const publishResultEntryAnnouncement = async ({
  academicYear,
  evaluationPeriod,
  action,
  deadlineAt,
  grades = [],
  systemEventKey,
}) => {
  const scope = formatGrades(grades);
  // Built on demand: only the "opened" message has a deadline to format.
  const messages = {
    opened: () =>
      `Student marks entry is now open for ${evaluationPeriod}, ${academicYear}${scope}. The deadline is ${formatDeadline(deadlineAt)} UTC.`,
    closed: () =>
      `Student marks entry for ${evaluationPeriod}, ${academicYear}${scope} has been closed by the administrator.`,
    deadline: () =>
      `The marks-entry deadline for ${evaluationPeriod}, ${academicYear}${scope} has been reached. Marks entry is now closed.`,
  };
  const subjects = {
    opened: "Student marks entry is now open",
    closed: "Student marks entry has been closed",
    deadline: "Student marks-entry deadline reached",
  };

  return Announcement.create({
    author: "Administration",
    subject: subjects[action],
    content: messages[action](),
    recipients: ["staff"],
    systemEventKey:
      systemEventKey ??
      `result-entry:${academicYear}:${evaluationPeriod}:${action}:${randomUUID()}`,
  });
};

export const publishDueResultEntryAnnouncements = async () => {
  const now = new Date();
  const dueWindows = await ResultEntryWindow.find({
    isOpen: true,
    deadlineAt: { $ne: null, $lte: now },
    deadlineAnnouncementSentAt: null,
  })
    .select("_id academicYear evaluationPeriod deadlineAt grades")
    .lean();

  for (const window of dueWindows) {
    const systemEventKey = `result-entry:${window._id}:deadline:${new Date(
      window.deadlineAt,
    ).getTime()}`;
    try {
      await publishResultEntryAnnouncement({
        academicYear: window.academicYear,
        evaluationPeriod: window.evaluationPeriod,
        action: "deadline",
        grades: window.grades ?? [],
        systemEventKey,
      });
    } catch (error) {
      if (error.code !== 11000) {
        console.error(
          "Result entry deadline announcement failed:",
          error.message,
        );
        continue;
      }
    }

    await ResultEntryWindow.updateOne(
      {
        _id: window._id,
        deadlineAt: { $lte: now },
        deadlineAnnouncementSentAt: null,
      },
      {
        $set: {
          isOpen: false,
          deadlineAnnouncementSentAt: now,
        },
      },
    );
  }
};
