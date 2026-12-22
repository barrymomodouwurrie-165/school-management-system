export const SCHOOL_GRADES = [7, 8, 9, 10, 11, 12];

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
