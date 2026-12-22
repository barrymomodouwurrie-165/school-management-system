import connectDB from "./config/db.js";
import app from "./app.js";
import { syncActivityLogRetention } from "./models/activityLog.js";
import { publishDueResultEntryAnnouncements } from "./services/resultEntryNotifications.js";
import { installErrorMonitor } from "./services/errorMonitor.js";
import {
  migrateLegacyCalendarEventTypes,
  startAcademicCalendarSync,
} from "./services/academicCalendar.js";

installErrorMonitor();

const PORT = process.env.PORT || 5000;

connectDB().then(async () => {
  await migrateLegacyCalendarEventTypes();
  await startAcademicCalendarSync();
  const checkResultEntryDeadlines = () => {
    publishDueResultEntryAnnouncements().catch((error) => {
      console.error("Result entry deadline check failed:", error.message);
    });
  };
  checkResultEntryDeadlines();
  syncActivityLogRetention();
  setInterval(checkResultEntryDeadlines, 15_000);

  const server = app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
  });
  server.on("error", (error) => {
    if (error.code === "EADDRINUSE" || error.code === "EACCES") {
      console.error(
        `Port ${PORT} is unavailable (${error.code}). Set a different PORT in Backend/.env and update the proxy target in Frondend/vite.config.js.`,
      );
    } else {
      console.error("Server failed to start:", error.message);
    }
    process.exit(1);
  });
});
