import { Fragment, useEffect, useState } from "react";
import { getActivityLogActions, getActivityLogs } from "../utils/adminApi";

const PAGE_SIZE = 50;
const EMPTY_FILTERS = { action: "", startDate: "", endDate: "" };

const formatAction = (action) =>
  action
    .toLowerCase()
    .split("_")
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");

const formatDateTime = (value) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Time unavailable";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
};

const getActionBadge = (action) => {
  if (action === "LOGIN_FAILED") return "badge-error";
  if (action.startsWith("DELETE")) return "badge-warning";
  if (["LOGIN", "LOGOUT"].includes(action)) return "badge-ghost";
  return "badge-info";
};

const summarizeDetails = (log) => {
  const details = log.details || {};
  if (log.action === "LOGIN_FAILED") {
    return `Attempted "${details.attemptedIdentifier ?? "unknown"}" as ${details.attemptedRole ?? "unknown role"}`;
  }
  if (log.action === "UPDATE_GRADE") {
    return `${details.subject} · ${details.className} · ${details.term} — ${details.changedCount} student${details.changedCount === 1 ? "" : "s"}`;
  }
  if (log.action === "UPDATE_ATTENDANCE") {
    return `${details.className} · ${details.date} (${details.call} call) — ${details.presentCount} present, ${details.absentCount} absent`;
  }
  if (log.action === "CHANGE_ROLE") {
    return `${details.name}: ${details.from || "none"} → ${details.to || "none"}`;
  }
  if (details.changes && !Array.isArray(details.changes)) {
    const fields = Object.keys(details.changes);
    return `${details.name ?? details.title ?? details.headline ?? details.subject ?? ""}${fields.length ? ` — changed ${fields.join(", ")}` : ""}`;
  }
  return (
    details.name ??
    details.title ??
    details.headline ??
    details.subject ??
    details.className ??
    ""
  );
};

const AdminActivityLog = ({ isOpen }) => {
  const [actions, setActions] = useState([]);
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [appliedFilters, setAppliedFilters] = useState(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const [logs, setLogs] = useState([]);
  const [pagination, setPagination] = useState(null);
  const [expandedId, setExpandedId] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    getActivityLogActions()
      .then(setActions)
      .catch(() => setActions([]));
  }, []);

  useEffect(() => {
    let active = true;
    getActivityLogs({ ...appliedFilters, page, limit: PAGE_SIZE })
      .then((result) => {
        if (!active) return;
        setLogs(result.logs);
        setPagination(result.pagination);
      })
      .catch((loadError) => {
        if (active) setError(loadError.message);
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [appliedFilters, page]);

  const loadLogs = (nextFilters, nextPage) => {
    setIsLoading(true);
    setError("");
    setAppliedFilters(nextFilters);
    setPage(nextPage);
  };

  const applyFilters = (event) => {
    event.preventDefault();
    loadLogs({ ...filters }, 1);
  };

  const resetFilters = () => {
    setFilters(EMPTY_FILTERS);
    loadLogs(EMPTY_FILTERS, 1);
  };

  return (
    <main className={`${isOpen ? "" : "pt-[82px]"} px-4 py-6`}>
      <div className="mx-auto max-w-6xl">
        <h1 className="text-xl font-bold">ACTIVITY LOG</h1>
        <p className="mt-1 text-sm text-base-content/70">
          Sign-ins and important changes made by staff, students, guardians,
          and administrators. Entries are read-only and kept for one year.
        </p>

        <form
          onSubmit={applyFilters}
          className="my-5 flex flex-wrap items-end gap-4 rounded-lg bg-white p-4 shadow-sm"
        >
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Action</span>
            <select
              className="select select-bordered select-sm min-w-48"
              value={filters.action}
              onChange={(event) =>
                setFilters((current) => ({ ...current, action: event.target.value }))
              }
            >
              <option value="">All actions</option>
              {actions.map((action) => (
                <option key={action} value={action}>
                  {formatAction(action)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">From</span>
            <input
              type="date"
              className="input input-bordered input-sm"
              value={filters.startDate}
              onChange={(event) =>
                setFilters((current) => ({ ...current, startDate: event.target.value }))
              }
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">To</span>
            <input
              type="date"
              className="input input-bordered input-sm"
              value={filters.endDate}
              min={filters.startDate || undefined}
              onChange={(event) =>
                setFilters((current) => ({ ...current, endDate: event.target.value }))
              }
            />
          </label>
          <button type="submit" className="btn btn-sm btn-primary">
            Apply
          </button>
          <button type="button" className="btn btn-sm btn-ghost" onClick={resetFilters}>
            Reset
          </button>
          {pagination && (
            <p className="text-sm text-base-content/70">
              {pagination.total} {pagination.total === 1 ? "entry" : "entries"}
            </p>
          )}
        </form>

        {error && (
          <p role="alert" className="mb-4 text-sm text-error">
            {error}
          </p>
        )}

        <div className="overflow-x-auto rounded-lg bg-white shadow-sm">
          <table className="table table-zebra table-sm">
            <thead>
              <tr>
                <th>Time</th>
                <th>User</th>
                <th>Action</th>
                <th>Details</th>
                <th>IP address</th>
              </tr>
            </thead>
            <tbody>
              {isLoading ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center">
                    <span className="loading loading-spinner loading-sm" /> Loading activity…
                  </td>
                </tr>
              ) : logs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-base-content/60">
                    No activity matches these filters.
                  </td>
                </tr>
              ) : (
                logs.map((log) => (
                  <Fragment key={log.id}>
                    <tr
                      className="cursor-pointer"
                      onClick={() =>
                        setExpandedId((current) => (current === log.id ? null : log.id))
                      }
                    >
                      <td className="whitespace-nowrap">{formatDateTime(log.createdAt)}</td>
                      <td>
                        {log.user ? (
                          <>
                            <p className="font-medium">{log.user.name || log.user.username}</p>
                            <p className="text-xs capitalize text-base-content/60">
                              {log.user.role}
                              {log.user.email ? ` · ${log.user.email}` : ""}
                            </p>
                          </>
                        ) : (
                          <span className="text-base-content/60">Unknown</span>
                        )}
                      </td>
                      <td>
                        <span className={`badge badge-sm whitespace-nowrap ${getActionBadge(log.action)}`}>
                          {formatAction(log.action)}
                        </span>
                      </td>
                      <td className="max-w-md">{summarizeDetails(log)}</td>
                      <td className="whitespace-nowrap text-xs">{log.ipAddress || "—"}</td>
                    </tr>
                    {expandedId === log.id && (
                      <tr>
                        <td colSpan={5}>
                          <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded bg-base-200 p-3 text-xs">
                            {JSON.stringify(log.details, null, 2)}
                          </pre>
                          {log.userAgent && (
                            <p className="mt-1 text-xs text-base-content/60">
                              Device: {log.userAgent}
                            </p>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))
              )}
            </tbody>
          </table>
        </div>

        {pagination && pagination.totalPages > 1 && (
          <div className="mt-4 flex items-center justify-end gap-3 text-sm">
            <button
              type="button"
              className="btn btn-sm"
              disabled={page <= 1 || isLoading}
              onClick={() => loadLogs(appliedFilters, page - 1)}
            >
              Previous
            </button>
            <span>
              Page {pagination.page} of {pagination.totalPages}
            </span>
            <button
              type="button"
              className="btn btn-sm"
              disabled={page >= pagination.totalPages || isLoading}
              onClick={() => loadLogs(appliedFilters, page + 1)}
            >
              Next
            </button>
          </div>
        )}
      </div>
    </main>
  );
};

export default AdminActivityLog;
