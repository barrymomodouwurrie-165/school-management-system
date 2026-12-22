// Keeps the most recent server errors in memory so administrators can see
// them on the System Status page. The list starts empty whenever the server
// restarts; long-term error history belongs in the hosting provider's logs.
const MAX_ERRORS = 25;
const MAX_MESSAGE_LENGTH = 500;
const recentErrors = [];
let installed = false;

const formatArgument = (argument) => {
  if (argument instanceof Error) return argument.message;
  if (typeof argument === "string") return argument;
  try {
    return JSON.stringify(argument);
  } catch {
    return String(argument);
  }
};

export const recordError = (...args) => {
  recentErrors.unshift({
    message: args.map(formatArgument).join(" ").slice(0, MAX_MESSAGE_LENGTH),
    at: new Date().toISOString(),
  });
  recentErrors.length = Math.min(recentErrors.length, MAX_ERRORS);
};

export const getRecentErrors = () => recentErrors.map((entry) => ({ ...entry }));

/**
 * Routes report failures with console.error, so recording those calls
 * captures every handled server error without changing each route.
 */
export const installErrorMonitor = () => {
  if (installed) return;
  installed = true;
  const originalConsoleError = console.error.bind(console);
  console.error = (...args) => {
    recordError(...args);
    originalConsoleError(...args);
  };
};
