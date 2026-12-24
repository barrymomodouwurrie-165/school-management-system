import { useEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { getAdminClassResults, getAdminResultOptions } from "../utils/adminApi";
import ResultReport from "./ResultReport";

const SELECTORS = [
  { field: "academicYear", label: "Academic year", options: "academicYears" },
  { field: "evaluationPeriod", label: "Term", options: "terms" },
  { field: "className", label: "Class", options: "classes" },
];

const AdminStudentResults = () => {
  const [options, setOptions] = useState(null);
  const [optionsError, setOptionsError] = useState("");
  const [selection, setSelection] = useState({
    academicYear: "",
    evaluationPeriod: "",
    className: "",
  });
  const [publishedOnly, setPublishedOnly] = useState(false);
  const [loaded, setLoaded] = useState({ key: "", students: [], error: "" });
  const [search, setSearch] = useState("");
  const [printReports, setPrintReports] = useState(null);
  const visibleReportsRef = useRef([]);
  const singleReportRef = useRef(null);

  useEffect(() => {
    let active = true;
    getAdminResultOptions()
      .then((result) => {
        if (active) setOptions(result);
      })
      .catch((error) => {
        if (active) setOptionsError(error.message);
      });
    return () => {
      active = false;
    };
  }, []);

  const hasSelection = Object.values(selection).every(Boolean);
  const requestKey = JSON.stringify([selection, publishedOnly]);

  useEffect(() => {
    if (!hasSelection) return undefined;

    let active = true;
    const [filters, onlyPublished] = JSON.parse(requestKey);
    getAdminClassResults({ ...filters, publishedOnly: onlyPublished })
      .then((result) => {
        if (active) {
          setLoaded({ key: requestKey, students: result.students, error: "" });
        }
      })
      .catch((error) => {
        if (active) {
          setLoaded({ key: requestKey, students: [], error: error.message });
        }
      });
    return () => {
      active = false;
    };
  }, [hasSelection, requestKey]);

  const isLoading = hasSelection && loaded.key !== requestKey;
  const students = hasSelection && !isLoading ? loaded.students : [];
  const query = search.trim().toLowerCase();
  const visibleStudents = students.filter(
    ({ student }) =>
      student.fullName.toLowerCase().includes(query) ||
      student.studentId.toLowerCase().includes(query),
  );
  const visibleReports = visibleStudents.filter((entry) => entry.report);
  const withResults = students.filter((entry) => entry.report).length;
  const withDrafts = students.filter((entry) => entry.draftCount > 0).length;

  useEffect(() => {
    visibleReportsRef.current = visibleReports;
  });

  // Reports are copied outside the dashboard layout just before printing, so
  // the browser's own print command (Ctrl+P) works as well as the buttons.
  useEffect(() => {
    const showPrintCopy = () => {
      const reports = singleReportRef.current
        ? [singleReportRef.current]
        : visibleReportsRef.current;
      flushSync(() => setPrintReports(reports.length ? reports : null));
    };
    const removePrintCopy = () => {
      singleReportRef.current = null;
      setPrintReports(null);
    };
    window.addEventListener("beforeprint", showPrintCopy);
    window.addEventListener("afterprint", removePrintCopy);
    return () => {
      window.removeEventListener("beforeprint", showPrintCopy);
      window.removeEventListener("afterprint", removePrintCopy);
    };
  }, []);

  const print = (entry = null) => {
    singleReportRef.current = entry;
    window.print();
  };

  return (
    <section className="space-y-4">
      <header>
        <h3 className="font-bold">View student results</h3>
        <p className="text-sm text-base-content/70">
          Choose an academic year, term and class to see every student&apos;s
          report. Results marked Draft are not visible to students yet.
        </p>
      </header>

      {optionsError ? (
        <p role="alert" className="text-sm text-error">
          {optionsError}
        </p>
      ) : !options ? (
        <p role="status">Loading result selections...</p>
      ) : (
        <div className="space-y-3 rounded-lg bg-white p-4 shadow-sm">
          <div className="grid gap-3 sm:grid-cols-3">
            {SELECTORS.map(({ field, label, options: optionKey }) => (
              <label key={field} className="form-control">
                <span className="label-text mb-1">{label}</span>
                <select
                  className="select select-bordered select-sm"
                  value={selection[field]}
                  onChange={(event) => {
                    const { value } = event.target;
                    setSelection((current) => ({ ...current, [field]: value }));
                    setSearch("");
                  }}
                >
                  <option value="">Select {label.toLowerCase()}</option>
                  {options[optionKey].map((value) => (
                    <option key={value} value={value}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
          <label className="flex w-fit cursor-pointer items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="checkbox checkbox-sm"
              checked={publishedOnly}
              onChange={(event) => setPublishedOnly(event.target.checked)}
            />
            Published only (what students see)
          </label>
        </div>
      )}

      {!options ? null : !hasSelection ? (
        <Notice>Select an academic year, term, and class to view results.</Notice>
      ) : isLoading ? (
        <p role="status" className="py-6 text-center">
          Loading students&apos; results...
        </p>
      ) : loaded.error ? (
        <p role="alert" className="text-sm text-error">
          {loaded.error}
        </p>
      ) : !students.length ? (
        <Notice>No students or results were found for this selection.</Notice>
      ) : (
        <>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p role="status" className="text-sm">
              {students.length} student{students.length === 1 ? "" : "s"}:{" "}
              {withResults} with {publishedOnly ? "published " : ""}results,{" "}
              {students.length - withResults} without. {withDrafts} with
              unpublished marks.
            </p>
            <div className="flex flex-wrap gap-2">
              <input
                type="search"
                aria-label="Find a student by name or ID"
                placeholder="Find by name or ID"
                className="input input-bordered input-sm"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!visibleReports.length}
                onClick={() => print()}
              >
                Print {visibleReports.length} report
                {visibleReports.length === 1 ? "" : "s"}
              </button>
            </div>
          </div>

          {!visibleStudents.length && (
            <Notice>No student in this class matches your search.</Notice>
          )}
          <div className="mx-auto max-w-5xl space-y-8">
            {visibleStudents.map((entry) =>
              entry.report ? (
                <div key={entry.id} className="space-y-2">
                  <div className="flex justify-end">
                    <button
                      type="button"
                      className="btn btn-outline btn-sm"
                      aria-label={`Print ${entry.student.fullName}'s report`}
                      onClick={() => print(entry)}
                    >
                      Print
                    </button>
                  </div>
                  <ResultReport result={entry.report} />
                </div>
              ) : (
                <div
                  key={entry.id}
                  className="rounded-lg border border-base-300 bg-white p-4 shadow-sm"
                >
                  <p className="font-bold">
                    {entry.student.fullName} ({entry.student.studentId})
                  </p>
                  <p className="text-sm text-base-content/70">
                    {entry.draftCount > 0
                      ? "No published results yet."
                      : "No results entered."}
                  </p>
                </div>
              ),
            )}
          </div>
        </>
      )}

      {printReports &&
        createPortal(
          <div className="result-print-root">
            {printReports.map((entry) => (
              <ResultReport key={entry.id} result={entry.report} />
            ))}
          </div>,
          document.body,
        )}
    </section>
  );
};

const Notice = ({ children }) => (
  <p className="rounded-lg bg-white p-6 text-center text-base-content/70 shadow-sm">
    {children}
  </p>
);

export default AdminStudentResults;
