import { PotentialClientStatus } from "@prisma/client";
import * as potentialClientService from "../services/potentialClientService.js";
import { handle } from "../utils/http.js";
import { getParam } from "../utils/params.js";
import { getPagination, getQueryString } from "../utils/query.js";

export const getAll = handle(async (req, res) => {
  const status = getQueryString(req, "status");
  res.json(
    await potentialClientService.findAll({
      ...getPagination(req),
      search: getQueryString(req, "search"),
      status: Object.values(PotentialClientStatus).find((s) => s === status),
    })
  );
});

export const create = handle(async (req, res) => {
  res
    .status(201)
    .json(await potentialClientService.create(req.body ?? {}, req.employee?.id));
});

export const update = handle(async (req, res) => {
  res.json(
    await potentialClientService.update(
      getParam(req.params["id"]),
      req.body ?? {},
      req.employee?.id
    )
  );
});

export const archive = handle(async (req, res) => {
  res.json(
    await potentialClientService.setArchived(
      getParam(req.params["id"]),
      true,
      req.employee?.id
    )
  );
});

export const restore = handle(async (req, res) => {
  res.json(
    await potentialClientService.setArchived(
      getParam(req.params["id"]),
      false,
      req.employee?.id
    )
  );
});

export const convert = handle(async (req, res) => {
  res
    .status(201)
    .json(
      await potentialClientService.convert(
        getParam(req.params["id"]),
        req.employee?.id
      )
    );
});
