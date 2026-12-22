import { useEffect, useState } from "react";
import { FaSyncAlt } from "react-icons/fa";
import { getSystemStatus } from "../utils/adminApi";

const formatDateTime = (value) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Time unavailable";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
};

const formatUptime = (seconds) => {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days) return `${days}d ${hours}h`;
  if (hours) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
};

const formatReason = (reason) =>
  reason === "incorrect_password"
    ? "Wrong password"
    : reason === "unknown_account"
      ? "Unknown account"
      : reason || "—";

const StatusBadge = ({ ok, children }) => (
  <span
    className={`badge ${ok ? "badge-success" : "badge-error"} badge-sm text-white`}
  >
    {children}
  </span>
);

const Card = ({ title, children }) => (
  <section className="rounded-lg p-4 shadow-md">
    <h2 className="mb-3 font-bold">{title}</h2>
    {children}
  </section>
);

const Row = ({ label, children }) => (
  <div className="flex items-center justify-between gap-3 border-t py-2 text-sm first:border-t-0">
    <span className="text-base-content/70">{label}</span>
    <span className="text-right font-medium">{children}</span>
  </div>
);

const AdminSystemStatus = () => {
  const [status, setStatus] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [refreshCount, setRefreshCount] = useState(0);

  useEffect(() => {
    let active = true;
    getSystemStatus()
      .then((result) => {
        if (active) {
          setStatus(result);
          setError("");
        }
      })
      .catch((requestError) => {
        if (active) {
          setError(requestError.message || "Unable to retrieve system status.");
        }
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [refreshCount]);

  const loadStatus = () => {
    setIsLoading(true);
    setRefreshCount((count) => count + 1);
  };

  const databaseOk = status?.database?.status === "connected";
  const failedLogins = status?.security?.failedLoginsLastDay ?? 0;

  return (
    <main className="p-4">
      <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold">SYSTEM STATUS</h1>
          <p className="text-sm text-base-content/70">
            {status
              ? `Last checked ${formatDateTime(status.checkedAt)}`
              : "Health of the server, database and sign-ins."}
          </p>
        </div>
        <button
          type="button"
          className="btn btn-outline btn-sm rounded-lg"
          onClick={loadStatus}
          disabled={isLoading}
        >
          <FaSyncAlt className={isLoading ? "animate-spin" : ""} />
          {isLoading ? "Checking..." : "Refresh"}
        </button>
      </header>

      {error && (
        <div role="alert" className="alert alert-error mb-4 text-white">
          <div>
            <p className="font-bold">The server could not be reached</p>
            <p className="text-sm">{error}</p>
          </div>
        </div>
      )}

      {status && (
        <div className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            <Card title="Server">
              <Row label="Status">
                <StatusBadge ok>Running</StatusBadge>
              </Row>
              <Row label="Running for">
                {formatUptime(status.server.uptimeSeconds)}
              </Row>
              <Row label="Started">{formatDateTime(status.server.startedAt)}</Row>
              <Row label="Environment">{status.server.environment}</Row>
              <Row label="App version">{status.server.appVersion}</Row>
              <Row label="Node.js">{status.server.nodeVersion}</Row>
              <Row label="Memory used">{status.server.memoryUsedMb} MB</Row>
            </Card>

            <Card title="Database">
              <Row label="Status">
                <StatusBadge ok={databaseOk}>
                  {databaseOk ? "Connected" : status.database.status}
                </StatusBadge>
              </Row>
              <Row label="Response time">
                {status.database.latencyMs === null
                  ? "—"
                  : `${status.database.latencyMs} ms`}
              </Row>
            </Card>

            <Card title="Services">
              <Row label="AI study coach">
                <StatusBadge ok={status.services.studyCoachConfigured}>
                  {status.services.studyCoachConfigured
                    ? "Configured"
                    : "Not configured"}
                </StatusBadge>
              </Row>
              <Row label="Activity log kept for">
                {status.services.logRetentionDays} days
              </Row>
            </Card>
          </div>

          {status.accounts && status.security && (
            <div className="grid gap-4 md:grid-cols-2">
              <Card title="Sign-ins (last 24 hours)">
                <Row label="Successful sign-ins">
                  {status.security.loginsLastDay}
                </Row>
                <Row label="Failed sign-ins">
                  <span className={failedLogins >= 20 ? "text-error" : ""}>
                    {failedLogins}
                  </span>
                </Row>
                {failedLogins >= 20 && (
                  <p className="mt-2 text-sm text-error">
                    Many failed sign-ins can mean someone is guessing
                    passwords. Check the list below for a repeated account or
                    IP address.
                  </p>
                )}
              </Card>

              <Card title="Accounts waiting for a first password change">
                <Row label="Students">
                  {status.accounts.studentsAwaitingPasswordChange}
                </Row>
                <Row label="Guardians">
                  {status.accounts.guardiansAwaitingPasswordChange}
                </Row>
              </Card>
            </div>
          )}

          {status.security && (
            <Card title="Recent failed sign-ins">
              {status.security.recentFailedLogins.length ? (
                <div className="overflow-x-auto">
                  <table className="table table-sm">
                    <thead>
                      <tr>
                        <th>Time</th>
                        <th>Account tried</th>
                        <th>Role</th>
                        <th>Reason</th>
                        <th>IP address</th>
                      </tr>
                    </thead>
                    <tbody>
                      {status.security.recentFailedLogins.map((login, index) => (
                        <tr key={`${login.at}-${index}`}>
                          <td className="whitespace-nowrap">
                            {formatDateTime(login.at)}
                          </td>
                          <td className="break-all">{login.identifier || "—"}</td>
                          <td>{login.role || "—"}</td>
                          <td>{formatReason(login.reason)}</td>
                          <td className="break-all">{login.ipAddress || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="text-sm text-base-content/70">
                  No failed sign-ins recorded.
                </p>
              )}
            </Card>
          )}

          <Card title="Recent server errors">
            <p className="mb-2 text-xs text-base-content/60">
              Errors since the server last started. Older errors are in the
              hosting provider's logs.
            </p>
            {status.recentErrors.length ? (
              <ul className="space-y-2">
                {status.recentErrors.map((entry, index) => (
                  <li
                    key={`${entry.at}-${index}`}
                    className="rounded-md border p-2 text-sm"
                  >
                    <p className="text-xs text-base-content/60">
                      {formatDateTime(entry.at)}
                    </p>
                    <p className="break-words font-mono text-xs">
                      {entry.message}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-success">
                No errors since the server started.
              </p>
            )}
          </Card>
        </div>
      )}
    </main>
  );
};

export default AdminSystemStatus;
