import cron from "node-cron";
import { sendPendingSalesReminder } from "../services/pendingSalesReminderService.js";

// 9:00 AM (Africa/Nairobi) on the 5th and 20th: every director gets an SMS
// summary of pending sales and an email with the breakdown and a CSV
const CRON_SCHEDULE = "0 9 5,20 * *";
const TIMEZONE = "Africa/Nairobi";

export function startPendingSalesReminderCron(): void {
  cron.schedule(
    CRON_SCHEDULE,
    async () => {
      const now = new Date();
      console.log(
        `[Pending Sales Reminder Cron] Running at ${now.toISOString()} (${TIMEZONE})`
      );
      try {
        const result = await sendPendingSalesReminder(now);
        console.log(
          `[Pending Sales Reminder Cron] Pending sales: ${result.pendingSales}, Clients: ${result.clientsOwing}, SMS: ${result.smsSent}, Emails: ${result.emailsSent}`
        );
        if (result.errors.length > 0) {
          console.error(
            "[Pending Sales Reminder Cron] Errors:",
            JSON.stringify(result.errors, null, 2)
          );
        }
      } catch (err) {
        console.error("[Pending Sales Reminder Cron] Failed:", err);
      }
    },
    { timezone: TIMEZONE }
  );
  console.log(
    `[Pending Sales Reminder Cron] Scheduled: ${CRON_SCHEDULE} (${TIMEZONE})`
  );
}
