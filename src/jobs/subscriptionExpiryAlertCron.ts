import cron from "node-cron";
import { notifyDirectorsOfExpiringSubscriptions } from "../services/subscriptionExpiryAlertService.js";

// Daily at 9:00 AM (Africa/Nairobi): directors get one SMS listing client
// subscriptions that expire in 3 days or less
const CRON_SCHEDULE = "0 9 * * *";
const TIMEZONE = "Africa/Nairobi";

export function startSubscriptionExpiryAlertCron(): void {
  cron.schedule(
    CRON_SCHEDULE,
    async () => {
      const now = new Date();
      console.log(
        `[Subscription Expiry Alert Cron] Running at ${now.toISOString()} (${TIMEZONE})`
      );
      try {
        const result = await notifyDirectorsOfExpiringSubscriptions(now);
        console.log(
          `[Subscription Expiry Alert Cron] Expiring: ${result.expiringCount}, Director SMS: ${result.directorSmsSent}`
        );
        if (result.errors.length > 0) {
          console.error(
            "[Subscription Expiry Alert Cron] Errors:",
            JSON.stringify(result.errors, null, 2)
          );
        }
      } catch (err) {
        console.error("[Subscription Expiry Alert Cron] Failed:", err);
      }
    },
    { timezone: TIMEZONE }
  );
  console.log(
    `[Subscription Expiry Alert Cron] Scheduled: ${CRON_SCHEDULE} (${TIMEZONE})`
  );
}
