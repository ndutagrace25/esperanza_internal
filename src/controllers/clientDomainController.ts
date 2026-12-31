import type { Request } from "express";
import * as clientDomainService from "../services/clientDomainService.js";
import {
  buildDomainsCsv,
  buildDomainsPdf,
} from "../services/clientDomainExportService.js";
import * as clientDomainSmsService from "../services/clientDomainSmsService.js";
import { handle, sendPdf } from "../utils/http.js";
import { getParam } from "../utils/params.js";
import { getPagination, getQueryString } from "../utils/query.js";

function getFilter(req: Request): clientDomainService.ClientDomainFilter {
  const status = getQueryString(req, "status");
  return {
    search: getQueryString(req, "search"),
    status: status === "DUE" || status === "EXPIRED" ? status : undefined,
  };
}

export const getAll = handle(async (req, res) => {
  res.json(
    await clientDomainService.findAll({ ...getPagination(req), ...getFilter(req) })
  );
});

export const create = handle(async (req, res) => {
  res
    .status(201)
    .json(await clientDomainService.create(req.body ?? {}, req.employee?.id));
});

export const update = handle(async (req, res) => {
  res.json(
    await clientDomainService.update(
      getParam(req.params["id"]),
      req.body ?? {},
      req.employee?.id
    )
  );
});

export const getClientSms = handle(async (req, res) => {
  res.json(await clientDomainSmsService.getDraft(getParam(req.params["id"])));
});

export const sendClientSms = handle(async (req, res) => {
  res.json(
    await clientDomainSmsService.send(
      getParam(req.params["id"]),
      req.body ?? {},
      req.employee?.id
    )
  );
});

export const downloadPdf = handle(async (req, res) => {
  const domains = await clientDomainService.findForExport(getFilter(req));
  sendPdf(res, await buildDomainsPdf(domains), "clients-domains.pdf");
});

export const downloadCsv = handle(async (req, res) => {
  const domains = await clientDomainService.findForExport(getFilter(req));
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader(
    "Content-Disposition",
    'attachment; filename="clients-domains.csv"'
  );
  res.send(buildDomainsCsv(domains));
});
