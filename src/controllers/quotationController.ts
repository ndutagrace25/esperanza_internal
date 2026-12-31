import { QuotationStatus } from "@prisma/client";
import * as quotationService from "../services/quotationService.js";
import { emailQuotation } from "../services/clientEmailService.js";
import { uploadForQuotation } from "../services/signedDocumentService.js";
import { generateQuotationPdf } from "../services/salesDocumentPdfService.js";
import { handle, sendPdf } from "../utils/http.js";
import { getParam } from "../utils/params.js";
import { getPagination, getQueryString, parseSigned } from "../utils/query.js";

const parseStatus = (value: unknown) =>
  Object.values(QuotationStatus).find((s) => s === value);

export const getAll = handle(async (req, res) => {
  res.json(
    await quotationService.findAll({
      ...getPagination(req),
      search: getQueryString(req, "search"),
      status: parseStatus(getQueryString(req, "status")),
      signed: parseSigned(getQueryString(req, "signed")),
    })
  );
});

export const getPreviousTerms = handle(async (_req, res) => {
  res.json(await quotationService.findPreviousTerms());
});

export const create = handle(async (req, res) => {
  res
    .status(201)
    .json(await quotationService.create(req.body ?? {}, req.employee?.id));
});

export const update = handle(async (req, res) => {
  res.json(
    await quotationService.update(
      getParam(req.params["id"]),
      req.body ?? {},
      req.employee?.id
    )
  );
});

export const setStatus = handle(async (req, res) => {
  const status = parseStatus(req.body?.status);
  if (!status) {
    throw new Error("Invalid quotation status");
  }
  res.json(
    await quotationService.setStatus(
      getParam(req.params["id"]),
      status,
      req.employee?.id
    )
  );
});

export const remove = handle(async (req, res) => {
  await quotationService.remove(getParam(req.params["id"]), req.employee?.id);
  res.status(204).send();
});

export const convertToSale = handle(async (req, res) => {
  res
    .status(201)
    .json(
      await quotationService.convertToSale(
        getParam(req.params["id"]),
        req.employee?.id
      )
    );
});

export const sendEmail = handle(async (req, res) => {
  res.json(
    await emailQuotation(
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
      await uploadForQuotation(
        getParam(req.params["id"]),
        req.body,
        req.employee?.id
      )
    );
});

export const downloadPdf = handle(async (req, res) => {
  const quotation = await quotationService.findById(getParam(req.params["id"]));
  if (!quotation) {
    throw new Error("Quotation not found");
  }
  sendPdf(
    res,
    await generateQuotationPdf(quotation),
    `${quotation.quotationNumber}.pdf`
  );
});
