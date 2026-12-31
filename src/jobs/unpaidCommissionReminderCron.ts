import cron from "node-cron";
import { sendUnpaidCommissionReminder } from "../services/unpaidCommissionReminderService.js";

// 9:00 AM (Africa/Nairobi) on the 10th and 25th: every director gets an SMS
// listing sales people who are still owed commission
const CRON_SCHEDULE = "0 9 10,25 * *";
const TIMEZONE = "Africa/Nairobi";

export function startUnpaidCommissionReminderCron(): void {
  cron.schedule(
    CRON_SCHEDULE,
    async () => {
      console.log(
        `[Unpaid Commission Reminder Cron] Running at ${new Date().toISOString()} (${TIMEZONE})`
      );
      try {
        const result = await sendUnpaidCommissionReminder();
        console.log(
          `[Unpaid Commission Reminder Cron] People owed: ${result.peopleOwed}, SMS: ${result.smsSent}`
        );
        if (result.errors.length > 0) {
          console.error(
            "[Unpaid Commission Reminder Cron] Errors:",
            JSON.stringify(result.errors, null, 2)
          );
        }
      } catch (err) {
        console.error("[Unpaid Commission Reminder Cron] Failed:", err);
      }
    },
    { timezone: TIMEZONE }
  );
  console.log(
    `[Unpaid Commission Reminder Cron] Scheduled: ${CRON_SCHEDULE} (${TIMEZONE})`
  );
}
