import cron from "node-cron";
import { sendClientDomainReminders } from "../services/clientDomainReminderService.js";

// Daily at 9:00 AM (Africa/Nairobi): directors get an SMS about client domains that
// reached a new reminder stage (see clientDomainReminderService)
const CRON_SCHEDULE = "0 9 * * *";
const TIMEZONE = "Africa/Nairobi";

export function startClientDomainReminderCron(): void {
  cron.schedule(
    CRON_SCHEDULE,
    async () => {
      console.log(
        `[Client Domain Reminder Cron] Running at ${new Date().toISOString()} (${TIMEZONE})`
      );
      try {
        const result = await sendClientDomainReminders();
        console.log(
          `[Client Domain Reminder Cron] Domains: ${result.domains}, SMS: ${result.smsSent}`
        );
        if (result.errors.length > 0) {
          console.error(
            "[Client Domain Reminder Cron] Errors:",
            JSON.stringify(result.errors, null, 2)
          );
        }
      } catch (err) {
        console.error("[Client Domain Reminder Cron] Failed:", err);
      }
    },
    { timezone: TIMEZONE }
  );
  console.log(
    `[Client Domain Reminder Cron] Scheduled: ${CRON_SCHEDULE} (${TIMEZONE})`
  );
}
