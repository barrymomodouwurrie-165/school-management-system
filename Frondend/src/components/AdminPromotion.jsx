import { useEffect, useMemo, useState } from "react";
import {
  applyPromotion,
  getPromotionPreview,
  getPromotionRuns,
  undoPromotion,
} from "../utils/adminApi";

const OUTCOME_LABELS = {
  promote: "Promote",
  repeat: "Repeat",
  graduate: "Graduate",
  leave: "Leaving school",
};

const formatDate = (value) =>
  value
    ? new Date(value).toLocaleDateString(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
      })
    : "";

/**
 * End-of-year promotion: every student is promoted (or graduates from
 * Grades 9 and 12) unless the admin marks them as repeating or leaving.
 */
const AdminPromotion = () => {
  const [preview, setPreview] = useState(null);
  const [runs, setRuns] = useState([]);
  const [decisions, setDecisions] = useState({});
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [confirmStep, setConfirmStep] = useState(false);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let active = true;
    Promise.all([getPromotionPreview(), getPromotionRuns()])
      .then(([nextPreview, nextRuns]) => {
        if (!active) return;
        setPreview(nextPreview);
        setRuns(nextRuns);
        setDecisions(
          Object.fromEntries(
            nextPreview.classes.flatMap((group) =>
              group.students.map((student) => [
                student.id,
                { outcome: student.outcome, toClass: student.toClass },
              ]),
            ),
          ),
        );
      })
      .catch((requestError) => {
        if (active) setError(requestError.message);
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [refresh]);

  const reload = () => {
    setIsLoading(true);
    setConfirmStep(false);
    setRefresh((value) => value + 1);
  };

  const summary = useMemo(() => {
    const totals = { promote: 0, repeat: 0, graduate: 0, leave: 0 };
    for (const decision of Object.values(decisions)) totals[decision.outcome] += 1;
    return totals;
  }, [decisions]);

  const missingTargets = useMemo(
    () =>
      Object.values(decisions).filter(
        (decision) =>
          ["promote", "repeat"].includes(decision.outcome) && !decision.toClass,
      ).length,
    [decisions],
  );

  const setDecision = (group, studentId, outcome, toClass) => {
    setConfirmStep(false);
    setDecisions((current) => {
      const previous = current[studentId];
      const nextOutcome = outcome ?? previous.outcome;
      let nextClass = toClass;
      if (nextClass === undefined) {
        nextClass =
          nextOutcome === "promote"
            ? group.defaultPromoteTarget
            : nextOutcome === "repeat"
              ? group.className
              : null;
      }
      return { ...current, [studentId]: { outcome: nextOutcome, toClass: nextClass } };
    });
  };

  const setClassTarget = (group, toClass) => {
    setConfirmStep(false);
    setDecisions((current) => {
      const next = { ...current };
      for (const student of group.students) {
        if (next[student.id].outcome === "promote") {
          next[student.id] = { ...next[student.id], toClass };
        }
      }
      return next;
    });
  };

  const handleApply = async () => {
    setIsSaving(true);
    setError("");
    setMessage("");
    const payload = Object.entries(decisions).map(([studentId, decision]) => ({
      studentId,
      ...decision,
    }));
    try {
      let result;
      try {
        result = await applyPromotion(payload, false);
      } catch (requestError) {
        if (requestError.code !== "PROMOTION_LATE") throw requestError;
        if (!window.confirm(requestError.message)) return;
        result = await applyPromotion(payload, true);
      }
      setMessage(result.message);
      reload();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setIsSaving(false);
    }
  };

  const handleUndo = async (run) => {
    if (
      !window.confirm(
        `Undo the promotion from ${run.fromLabel}? Every student goes back to the class and status they had before it.`,
      )
    ) {
      return;
    }
    setError("");
    setMessage("");
    try {
      const result = await undoPromotion(run.id);
      setMessage(result.message);
      reload();
    } catch (requestError) {
      setError(requestError.message);
    }
  };

  if (isLoading) {
    return (
      <p role="status" className="p-4">
        Loading the promotion list...
      </p>
    );
  }

  const totalStudents = Object.keys(decisions).length;

  return (
    <div className="space-y-4 p-4">
      <header>
        <h2 className="text-lg font-bold">END-OF-YEAR PROMOTION</h2>
        {preview && (
          <p className="text-base-content/70">
            Move students from {preview.fromLabel} (ended {formatDate(preview.yearEndedOn)})
            into {preview.toLabel}. Everyone is promoted by default; Grade 9 and
            Grade 12 students graduate. Mark any student who repeats or leaves.
          </p>
        )}
      </header>

      {error && (
        <p role="alert" className="text-sm text-error">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="text-sm text-success">
          {message}
        </p>
      )}

      {preview?.activeRun ? (
        <div className="alert alert-success">
          <div>
            <p className="font-bold">Students have been promoted from {preview.fromLabel}.</p>
            <p className="text-sm">
              {preview.activeRun.summary.promoted} promoted, {preview.activeRun.summary.repeating}{" "}
              repeating, {preview.activeRun.summary.graduated} graduated,{" "}
              {preview.activeRun.summary.left} left, on {formatDate(preview.activeRun.createdAt)}.
              Grade 9 graduates continuing in the Senior school can be admitted from Manage
              Students with Admit to Senior.
            </p>
          </div>
        </div>
      ) : (
        preview && (
          <>
            {preview.isLate && (
              <div className="alert alert-warning">
                <span>
                  The {preview.toLabel} school year has already started. Promote students only if
                  this was missed at the end of {preview.fromLabel}.
                </span>
              </div>
            )}
            {preview.admittedForNewYear.length > 0 && (
              <p className="text-sm text-base-content/70">
                {preview.admittedForNewYear.length} student
                {preview.admittedForNewYear.length === 1 ? " was" : "s were"} admitted after{" "}
                {preview.fromLabel} ended and {preview.admittedForNewYear.length === 1 ? "is" : "are"}{" "}
                not included.
              </p>
            )}

            {preview.classes.length === 0 ? (
              <p className="rounded-lg p-6 text-center shadow-md">No students to promote.</p>
            ) : (
              preview.classes.map((group) => (
                <section key={group.className} className="rounded-lg border p-3 shadow-sm">
                  <header className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-semibold">
                      {group.className}
                      {group.grade && ` · Grade ${group.grade}`} · {group.students.length} students
                      {!group.isActiveClass && (
                        <span className="ml-2 text-sm text-warning">(class is inactive)</span>
                      )}
                    </h3>
                    {group.promoteOptions.length > 0 && (
                      <label className="flex items-center gap-2 text-sm">
                        Promote everyone to
                        <select
                          className="select select-bordered select-xs"
                          aria-label={`Class for students promoted from ${group.className}`}
                          defaultValue={group.defaultPromoteTarget ?? ""}
                          onChange={(event) => setClassTarget(group, event.target.value || null)}
                        >
                          <option value="">Choose</option>
                          {group.promoteOptions.map((name) => (
                            <option key={name}>{name}</option>
                          ))}
                        </select>
                      </label>
                    )}
                  </header>
                  {!group.grade && (
                    <p className="mb-2 text-sm text-warning">
                      This class is not set up under Academics, so its students can only stay in it
                      or leave.
                    </p>
                  )}
                  <div className="overflow-x-auto">
                    <table className="table table-sm">
                      <thead>
                        <tr>
                          <th>Student</th>
                          <th>Outcome</th>
                          <th>Next class</th>
                        </tr>
                      </thead>
                      <tbody>
                        {group.students.map((student) => {
                          const decision = decisions[student.id];
                          const classOptions =
                            decision.outcome === "promote"
                              ? group.promoteOptions
                              : decision.outcome === "repeat"
                                ? group.repeatOptions
                                : [];
                          return (
                            <tr key={student.id}>
                              <td>
                                {student.name}
                                <span className="block text-xs text-base-content/60">
                                  {student.studentId}
                                  {student.status === "Suspended" && " · Suspended"}
                                </span>
                              </td>
                              <td>
                                <select
                                  className="select select-bordered select-xs"
                                  aria-label={`Outcome for ${student.name}`}
                                  value={decision.outcome}
                                  onChange={(event) =>
                                    setDecision(group, student.id, event.target.value)
                                  }
                                >
                                  {group.allowedOutcomes.map((outcome) => (
                                    <option key={outcome} value={outcome}>
                                      {OUTCOME_LABELS[outcome]}
                                    </option>
                                  ))}
                                </select>
                              </td>
                              <td>
                                {classOptions.length ? (
                                  <select
                                    className="select select-bordered select-xs"
                                    aria-label={`Next class for ${student.name}`}
                                    value={decision.toClass ?? ""}
                                    onChange={(event) =>
                                      setDecision(
                                        group,
                                        student.id,
                                        decision.outcome,
                                        event.target.value || null,
                                      )
                                    }
                                  >
                                    <option value="">Choose</option>
                                    {classOptions.map((name) => (
                                      <option key={name}>{name}</option>
                                    ))}
                                  </select>
                                ) : decision.outcome === "promote" ? (
                                  <span className="text-xs text-error">
                                    Add a Grade {group.grade + 1} class first
                                  </span>
                                ) : (
                                  <span className="text-xs text-base-content/60">
                                    {decision.outcome === "graduate"
                                      ? "Graduates · read-only access for a year"
                                      : "Leaves · read-only access for a year"}
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              ))
            )}

            {totalStudents > 0 && (
              <div className="sticky bottom-0 rounded-lg border bg-base-100 p-3 shadow-md">
                <p className="text-sm">
                  <strong>{totalStudents}</strong> students: {summary.promote} promoted,{" "}
                  {summary.repeat} repeating, {summary.graduate} graduating, {summary.leave} leaving.
                </p>
                {missingTargets > 0 && (
                  <p className="text-sm text-error">
                    Choose the next class for {missingTargets} student
                    {missingTargets === 1 ? "" : "s"}.
                  </p>
                )}
                <div className="mt-2 flex gap-2">
                  {confirmStep ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={isSaving}
                        onClick={handleApply}
                      >
                        {isSaving ? "Promoting..." : `Confirm and promote ${totalStudents} students`}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={isSaving}
                        onClick={() => setConfirmStep(false)}
                      >
                        Back
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={missingTargets > 0}
                      onClick={() => setConfirmStep(true)}
                    >
                      Review and promote
                    </button>
                  )}
                </div>
              </div>
            )}
          </>
        )
      )}

      {runs.length > 0 && (
        <section className="rounded-lg border p-3 shadow-sm">
          <h3 className="mb-2 font-semibold">Past promotions</h3>
          <ul className="space-y-2 text-sm">
            {runs.map((run) => (
              <li key={run.id} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  From {run.fromLabel} on {formatDate(run.createdAt)}: {run.summary.promoted}{" "}
                  promoted, {run.summary.repeating} repeating, {run.summary.graduated} graduated,{" "}
                  {run.summary.left} left
                  {!run.isActive && ` · undone ${formatDate(run.undoneAt)}`}
                </span>
                {run.isActive &&
                  (run.undoBlockedReason ? (
                    <span className="text-xs text-base-content/60">
                      Can no longer be undone: {run.undoBlockedReason}
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-outline btn-xs"
                      onClick={() => handleUndo(run)}
                    >
                      Undo
                    </button>
                  ))}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
};

export default AdminPromotion;
