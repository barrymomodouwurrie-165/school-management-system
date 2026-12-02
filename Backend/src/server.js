import connectDB from "./config/db.js";
import app from "./app.js";
import { syncActivityLogRetention } from "./models/activityLog.js";
import { publishDueResultEntryAnnouncements } from "./services/resultEntryNotifications.js";

const PORT = process.env.PORT || 5000;

connectDB().then(() => {
  const checkResultEntryDeadlines = () => {
    publishDueResultEntryAnnouncements().catch((error) => {
      console.error("Result entry deadline check failed:", error.message);
    });
  };
  checkResultEntryDeadlines();
  syncActivityLogRetention();
  setInterval(checkResultEntryDeadlines, 15_000);

  app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
  });
});
