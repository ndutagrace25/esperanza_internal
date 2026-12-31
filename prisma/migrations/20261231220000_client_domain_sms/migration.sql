-- AlterTable
ALTER TABLE "client_domains" ADD COLUMN "last_client_sms_at" TIMESTAMP(3),
ADD COLUMN "last_client_sms_amount" DECIMAL(10,2);
