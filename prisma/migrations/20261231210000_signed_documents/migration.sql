-- CreateTable
CREATE TABLE "signed_documents" (
    "id" TEXT NOT NULL,
    "quotation_id" TEXT,
    "invoice_id" TEXT,
    "storage_path" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "superseded_at" TIMESTAMP(3),
    "uploaded_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "signed_documents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "signed_documents_one_document" CHECK (num_nonnulls("quotation_id", "invoice_id") = 1)
);

-- CreateIndex
CREATE UNIQUE INDEX "signed_documents_storage_path_key" ON "signed_documents"("storage_path");

-- CreateIndex
CREATE INDEX "signed_documents_quotation_id_idx" ON "signed_documents"("quotation_id");

-- CreateIndex
CREATE INDEX "signed_documents_invoice_id_idx" ON "signed_documents"("invoice_id");

-- AddForeignKey
ALTER TABLE "signed_documents" ADD CONSTRAINT "signed_documents_quotation_id_fkey" FOREIGN KEY ("quotation_id") REFERENCES "quotations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signed_documents" ADD CONSTRAINT "signed_documents_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "signed_documents" ADD CONSTRAINT "signed_documents_uploaded_by_id_fkey" FOREIGN KEY ("uploaded_by_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;
