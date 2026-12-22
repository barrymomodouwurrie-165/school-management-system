import { useEffect, useMemo, useState } from "react";
import { FaCalendarAlt, FaSave, FaTrash } from "react-icons/fa";
import { deleteTermDates, getTermDates, saveTermDates } from "../utils/adminApi";

const DAY = 24 * 60 * 60 * 1000;

const formatDate = (dateKey) => {
  const date = new Date(`${dateKey}T00:00:00`);
  return Number.isNaN(date.getTime())
    ? dateKey
    : date.toLocaleDateString(undefined, {
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric",
      });
};

const getTermLength = (term) => {
  const start = new Date(`${term.startDate}T00:00:00Z`);
  const end = new Date(`${term.endDate}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
    return "";
  }
  const days = Math.round((end - start) / DAY) + 1;
  const weeks = Math.ceil(days / 7);
  return `${weeks} week${weeks === 1 ? "" : "s"}`;
};

const describeCurrentPeriod = (current) => {
  if (!current) return "";
  const parts = [current.academicYear, current.periodLabel];
  if (current.daysRemaining !== undefined) {
    parts.push(
      current.daysRemaining === 0
        ? "last day of term"
        : `${current.daysRemaining} day${current.daysRemaining === 1 ? "" : "s"} left in term`,
    );
  }
  if (current.nextTermStartDate) {
    parts.push(`next term starts ${formatDate(current.nextTermStartDate)}`);
  }
  return parts.join(" · ");
};

const AdminTermDates = () => {
  const [data, setData] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const [selectedYear, setSelectedYear] = useState(null);
  const [terms, setTerms] = useState([]);
  const [status, setStatus] = useState({ type: "", message: "" });
  const [attendanceWarning, setAttendanceWarning] = useState(null);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    let active = true;
    getTermDates()
      .then((result) => {
        if (active) {
          setData(result);
          setLoadError("");
        }
      })
      .catch((error) => {
        if (active) setLoadError(error.message);
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [reloadKey]);

  const yearOptions = useMemo(() => {
    if (!data) return [];
    return [
      ...data.years.map((year) => ({ ...year, isSaved: true })),
      ...data.suggestedYears.map((year) => ({ ...year, isSaved: false })),
    ].sort((first, second) => second.startYear - first.startYear);
  }, [data]);

  const activeYearNumber = selectedYear ?? data?.currentStartYear;
  const activeYear = yearOptions.find(
    (year) => year.startYear === activeYearNumber,
  );
  const formTerms = terms.length ? terms : (activeYear?.terms ?? []);

  const selectYear = (startYear) => {
    setSelectedYear(startYear);
    setTerms([]);
    setAttendanceWarning(null);
    setStatus({ type: "", message: "" });
  };

  const updateTerm = (index, field, value) => {
    setAttendanceWarning(null);
    setTerms(
      formTerms.map((term, termIndex) =>
        termIndex === index ? { ...term, [field]: value } : term,
      ),
    );
  };

  const reload = () => {
    setIsLoading(true);
    setReloadKey((key) => key + 1);
  };

  const handleSave = async ({ confirm = false } = {}) => {
    if (!activeYear) return;
    setIsSaving(true);
    setStatus({ type: "", message: "" });
    try {
      const result = await saveTermDates(
        activeYear.startYear,
        formTerms.map(({ startDate, endDate }) => ({ startDate, endDate })),
        { confirmAttendanceOutsideTerms: confirm },
      );
      setAttendanceWarning(null);
      setTerms([]);
      setStatus({ type: "success", message: result.message });
      reload();
    } catch (error) {
      if (error.code === "ATTENDANCE_OUTSIDE_TERMS") {
        setAttendanceWarning({
          message: error.message,
          examples: error.examples,
          count: error.count,
        });
      } else {
        setStatus({ type: "error", message: error.message });
      }
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!activeYear?.isSaved) return;
    const confirmed = window.confirm(
      `Remove the saved term dates for ${activeYear.label}? The default schedule (13-week terms from 16 September) will apply to that year again.`,
    );
    if (!confirmed) return;

    setIsSaving(true);
    setStatus({ type: "", message: "" });
    try {
      const result = await deleteTermDates(activeYear.startYear);
      setTerms([]);
      setStatus({ type: "success", message: result.message });
      reload();
    } catch (error) {
      setStatus({ type: "error", message: error.message });
    } finally {
      setIsSaving(false);
    }
  };

  if (isLoading && !data) {
    return (
      <p role="status" className="py-8 text-center">
        Loading term dates...
      </p>
    );
  }

  if (loadError && !data) {
    return (
      <div role="alert" className="py-8 text-center">
        <p className="text-error">{loadError}</p>
        <button type="button" className="btn btn-outline btn-sm mt-3" onClick={reload}>
          Try again
        </button>
      </div>
    );
  }

  const usingDefault = data.current.source === "default";

  return (
    <section className="space-y-4">
      <div
        className={`alert ${usingDefault ? "alert-warning" : "alert-info"}`}
        role="status"
      >
        <FaCalendarAlt aria-hidden="true" />
        <div>
          <p className="font-bold">Today: {describeCurrentPeriod(data.current)}</p>
          {usingDefault && (
            <p className="text-sm">
              No term dates are saved for this academic year, so the default
              schedule is in use: 13-week terms starting 16 September. Save the
              real dates below.
            </p>
          )}
        </div>
      </div>

      <div className="rounded-lg p-4 shadow-md">
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <label className="form-control">
            <span className="label-text mb-1 font-semibold">Academic year</span>
            <select
              className="select select-bordered select-sm"
              value={activeYearNumber ?? ""}
              onChange={(event) => selectYear(Number(event.target.value))}
            >
              {yearOptions.map((year) => (
                <option key={year.startYear} value={year.startYear}>
                  {year.label}
                  {year.isSaved ? "" : " (not saved yet)"}
                </option>
              ))}
            </select>
          </label>
          {activeYear && (
            <p className="text-sm text-base-content/70">
              {activeYear.isSaved
                ? `Saved${activeYear.updatedAt ? ` · last changed ${new Date(activeYear.updatedAt).toLocaleDateString()}` : ""}`
                : "Not saved yet: the dates below are the default schedule. Adjust them and save."}
            </p>
          )}
        </div>

        {activeYear && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              handleSave();
            }}
          >
            <div className="overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>
                    <th>Term</th>
                    <th>Starts</th>
                    <th>Ends</th>
                    <th>Length</th>
                  </tr>
                </thead>
                <tbody>
                  {formTerms.map((term, index) => (
                    <tr key={term.name}>
                      <td className="whitespace-nowrap font-semibold">{term.name}</td>
                      <td>
                        <input
                          type="date"
                          className="input input-bordered input-sm"
                          value={term.startDate}
                          onChange={(event) =>
                            updateTerm(index, "startDate", event.target.value)
                          }
                          aria-label={`${term.name} start date`}
                          required
                        />
                      </td>
                      <td>
                        <input
                          type="date"
                          className="input input-bordered input-sm"
                          value={term.endDate}
                          min={term.startDate || undefined}
                          onChange={(event) =>
                            updateTerm(index, "endDate", event.target.value)
                          }
                          aria-label={`${term.name} end date`}
                          required
                        />
                      </td>
                      <td className="whitespace-nowrap text-sm text-base-content/70">
                        {getTermLength(term)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <p className="mt-2 text-xs text-base-content/60">
              Teachers can mark attendance only on school days inside these
              terms. The days between terms are breaks, and the terms appear on
              every school calendar automatically.
            </p>

            {attendanceWarning && (
              <div role="alert" className="alert alert-warning mt-4">
                <div>
                  <p className="font-bold">Saved attendance would fall outside a term</p>
                  <p className="text-sm">{attendanceWarning.message}</p>
                  {attendanceWarning.examples.length > 0 && (
                    <ul className="mt-1 list-disc pl-5 text-sm">
                      {attendanceWarning.examples.map((example) => (
                        <li key={`${example.date}-${example.className}`}>
                          {formatDate(example.date)} · {example.className}
                        </li>
                      ))}
                      {attendanceWarning.count > attendanceWarning.examples.length && (
                        <li>
                          and {attendanceWarning.count - attendanceWarning.examples.length} more
                        </li>
                      )}
                    </ul>
                  )}
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="btn btn-warning btn-sm"
                      onClick={() => handleSave({ confirm: true })}
                      disabled={isSaving}
                    >
                      Save anyway
                    </button>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => setAttendanceWarning(null)}
                      disabled={isSaving}
                    >
                      Go back and adjust
                    </button>
                  </div>
                </div>
              </div>
            )}

            {status.message && (
              <p
                role={status.type === "error" ? "alert" : "status"}
                className={`mt-4 text-sm ${status.type === "error" ? "text-error" : "text-success"}`}
              >
                {status.message}
              </p>
            )}

            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="submit"
                className="btn btn-primary btn-sm"
                disabled={isSaving || Boolean(attendanceWarning)}
              >
                <FaSave aria-hidden="true" />
                {isSaving ? "Saving..." : `Save ${activeYear.label} term dates`}
              </button>
              {activeYear.isSaved && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm text-error"
                  onClick={handleDelete}
                  disabled={isSaving}
                >
                  <FaTrash aria-hidden="true" />
                  Remove saved dates
                </button>
              )}
            </div>
          </form>
        )}
      </div>
    </section>
  );
};

export default AdminTermDates;
