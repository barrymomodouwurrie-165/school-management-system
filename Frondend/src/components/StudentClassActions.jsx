import { useEffect, useMemo, useState } from "react";
import {
  admitStudentToSenior,
  getAcademicClasses,
  getStudentClassHistory,
  moveStudentToClass,
} from "../utils/adminApi";

const REASON_LABELS = {
  admission: "Admitted",
  "senior-admission": "Admitted to Senior school",
  promotion: "Promoted",
  repeat: "Repeating",
  "class-change": "Class change",
  "grade-change": "Grade change",
  graduation: "Graduated",
  left: "Left the school",
};

const formatDate = (value) =>
  value
    ? new Date(value).toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : "";

const today = () => new Date().toISOString().slice(0, 10);

/**
 * Moves a student to another class, or admits a Grade 9 graduate to the
 * Senior school, and shows the student's class history.
 * mode is "move" or "admit-senior".
 */
const StudentClassActions = ({ student, mode, onClose, onDone }) => {
  const [classes, setClasses] = useState([]);
  const [history, setHistory] = useState([]);
  const [loadError, setLoadError] = useState("");
  const [className, setClassName] = useState("");
  const [effectiveDate, setEffectiveDate] = useState(today);
  const [note, setNote] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState("");
  const [admission, setAdmission] = useState(null);

  useEffect(() => {
    let active = true;
    Promise.all([getAcademicClasses(), getStudentClassHistory(student._id)])
      .then(([classList, classHistory]) => {
        if (!active) return;
        setClasses(classList.filter((item) => item.status !== "Inactive"));
        setHistory(classHistory);
      })
      .catch((requestError) => {
        if (active) setLoadError(requestError.message);
      });
    return () => {
      active = false;
    };
  }, [student._id]);

  const currentClass = classes.find((item) => item.name === student.class);
  const options = useMemo(() => {
    if (mode === "admit-senior") {
      return classes.filter((item) => item.section === "Senior" && item.grade === 10);
    }
    return classes.filter(
      (item) => item.section === student.section && item.name !== student.class,
    );
  }, [classes, mode, student.class, student.section]);

  const target = classes.find((item) => item.name === className);
  // Junior classes in a grade take the same subjects; Senior classes must
  // also share the programme.
  const sameStream =
    currentClass &&
    target &&
    currentClass.grade === target.grade &&
    currentClass.section === target.section &&
    (currentClass.section === "Junior" || currentClass.program === target.program);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setIsSaving(true);
    setError("");
    try {
      if (mode === "admit-senior") {
        const result = await admitStudentToSenior(student._id, {
          className,
          enrollmentDate: effectiveDate,
        });
        setAdmission(result);
        onDone(null, result.message);
      } else {
        const result = await moveStudentToClass(student._id, {
          className,
          effectiveDate,
          note,
        });
        onDone({ ...student, class: result.student.class }, result.message);
      }
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setIsSaving(false);
    }
  };

  const name = `${student.first_name} ${student.last_name}`;

  return (
    <section className="my-4 rounded-lg border p-4 shadow-sm">
      <header className="mb-3 flex items-start justify-between gap-3">
        <div>
          <h3 className="font-bold">
            {mode === "admit-senior" ? `Admit ${name} to the Senior school` : `Move ${name}`}
          </h3>
          <p className="text-sm text-base-content/70">
            {mode === "admit-senior"
              ? `Creates a new Senior student record with a new Senior student ID. Personal and guardian details are copied from Junior record ${student.student_id}.`
              : `Currently in ${student.class}. This year's marks move with the student to another ${student.section === "Junior" ? "class in the same grade" : "class in the same grade and programme"}; otherwise they stay with the class they were recorded in. Attendance always stays with its class.`}
          </p>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
          Close
        </button>
      </header>

      {loadError && (
        <p role="alert" className="text-sm text-error">
          {loadError}
        </p>
      )}

      {admission ? (
        <div className="alert alert-info">
          <div>
            <p className="font-bold">New Senior student login</p>
            <p>Student ID / username: {admission.credentials.username}</p>
            <p>
              Temporary password:{" "}
              <span className="font-mono">{admission.credentials.password}</span>
            </p>
            <p className="text-sm">
              Shown only once. The student must change it at first sign-in.
              {admission.guardianAccess?.created === false &&
                " The guardian's existing portal account now includes this record."}
            </p>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="grid gap-3 sm:grid-cols-2">
          <label className="form-control" htmlFor="class-action-class">
            <span className="label-text mb-1 font-semibold">
              {mode === "admit-senior" ? "Grade 10 class" : "New class"}
            </span>
            <select
              id="class-action-class"
              className="select select-bordered select-sm"
              value={className}
              onChange={(event) => setClassName(event.target.value)}
              required
            >
              <option value="">Choose a class</option>
              {options.map((item) => (
                <option key={item._id} value={item.name}>
                  {item.name} (Grade {item.grade}, {item.program})
                </option>
              ))}
            </select>
          </label>
          <label className="form-control" htmlFor="class-action-date">
            <span className="label-text mb-1 font-semibold">
              {mode === "admit-senior" ? "Enrolment date" : "Effective from"}
            </span>
            <input
              id="class-action-date"
              type="date"
              className="input input-bordered input-sm"
              value={effectiveDate}
              max={mode === "admit-senior" ? undefined : today()}
              onChange={(event) => setEffectiveDate(event.target.value)}
              required
            />
          </label>
          {mode === "move" && (
            <label className="form-control sm:col-span-2" htmlFor="class-action-note">
              <span className="label-text mb-1 font-semibold">Reason (optional)</span>
              <input
                id="class-action-note"
                className="input input-bordered input-sm"
                maxLength={500}
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="e.g. Change of subject combination"
              />
            </label>
          )}
          {mode === "move" && target && (
            <p className="text-sm sm:col-span-2">
              {sameStream
                ? `This year's results move with ${student.first_name} to ${target.name}.`
                : currentClass?.section === "Junior"
                  ? `Different grade: results stay with ${student.class}.`
                  : `Different stream: results stay with ${student.class}.`}
              {currentClass && currentClass.grade !== target.grade &&
                ` This changes the grade from ${currentClass.grade} to ${target.grade}.`}
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-error sm:col-span-2">
              {error}
            </p>
          )}
          <div className="sm:col-span-2">
            <button type="submit" className="btn btn-primary btn-sm" disabled={isSaving || !className}>
              {isSaving
                ? "Saving..."
                : mode === "admit-senior"
                  ? "Admit to Senior school"
                  : "Move student"}
            </button>
          </div>
        </form>
      )}

      {history.length > 0 && (
        <div className="mt-4">
          <h4 className="mb-2 text-sm font-semibold">Class history</h4>
          <ol className="space-y-1 text-sm">
            {history.map((entry) => (
              <li key={entry.id} className="flex flex-wrap gap-x-2">
                <span className="font-medium">{entry.className}</span>
                <span className="text-base-content/70">
                  {entry.academicYear} · {formatDate(entry.startDate)} –{" "}
                  {entry.isCurrent ? "now" : formatDate(entry.endDate)} ·{" "}
                  {REASON_LABELS[entry.startReason] ?? entry.startReason}
                  {entry.endReason && ` → ${REASON_LABELS[entry.endReason] ?? entry.endReason}`}
                  {entry.note && ` · ${entry.note}`}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
};

export default StudentClassActions;
