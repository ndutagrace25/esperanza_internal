import { InvoiceStatus } from "@prisma/client";
import * as invoiceService from "../services/invoiceService.js";
import { emailInvoice } from "../services/clientEmailService.js";
import { uploadForInvoice } from "../services/signedDocumentService.js";
import { generateInvoicePdf } from "../services/salesDocumentPdfService.js";
import { handle, sendPdf } from "../utils/http.js";
import { getParam } from "../utils/params.js";
import { getPagination, getQueryString, parseSigned } from "../utils/query.js";

export const getAll = handle(async (req, res) => {
  const status = getQueryString(req, "status");
  res.json(
    await invoiceService.findAll({
      ...getPagination(req),
      search: getQueryString(req, "search"),
      status: Object.values(InvoiceStatus).find((s) => s === status),
      signed: parseSigned(getQueryString(req, "signed")),
    })
  );
});

export const create = handle(async (req, res) => {
  res
    .status(201)
    .json(await invoiceService.create(req.body ?? {}, req.employee?.id));
});

export const updateDescription = handle(async (req, res) => {
  res.json(
    await invoiceService.updateDescription(
      getParam(req.params["id"]),
      req.body?.description,
      req.employee?.id
    )
  );
});

export const voidInvoice = handle(async (req, res) => {
  res.json(
    await invoiceService.voidInvoice(
      getParam(req.params["id"]),
      req.body?.reason,
      req.employee?.id
    )
  );
});

export const sendEmail = handle(async (req, res) => {
  res.json(
    await emailInvoice(
      getParam(req.params["id"]),
      req.body ?? {},
      req.employee?.id
    )
  );
});

export const uploadSigned = handle(async (req, res) => {
  res
    .status(201)
    .json(
      await uploadForInvoice(
        getParam(req.params["id"]),
        req.body,
        req.employee?.id
      )
    );
});

export const downloadPdf = handle(async (req, res) => {
  const invoice = await invoiceService.findById(getParam(req.params["id"]));
  if (!invoice) {
    throw new Error("Invoice not found");
  }
  sendPdf(res, await generateInvoicePdf(invoice), `${invoice.invoiceNumber}.pdf`);
});
