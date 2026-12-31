-- CreateTable
CREATE TABLE "client_domains" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "domain_name" TEXT NOT NULL,
    "renewal_date" DATE NOT NULL,
    "last_reminder_stage" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "client_domains_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "client_domains_domain_name_key" ON "client_domains"("domain_name");

-- CreateIndex
CREATE INDEX "client_domains_clientId_idx" ON "client_domains"("clientId");

-- CreateIndex
CREATE INDEX "client_domains_renewal_date_idx" ON "client_domains"("renewal_date");

-- AddForeignKey
ALTER TABLE "client_domains" ADD CONSTRAINT "client_domains_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
