import { Router } from "express";
import { authorize } from "../middleware/authorize.js";
import * as signedDocumentService from "../services/signedDocumentService.js";
import { handle } from "../utils/http.js";
import { getParam } from "../utils/params.js";

const router = Router();

// Everything here is director-only. Uploads are on the quotation and invoice routes.
router.use(authorize("DIRECTOR"));

router.get(
  "/:id/url",
  handle(async (req, res) => {
    res.json(await signedDocumentService.getUrl(getParam(req.params["id"])));
  })
);

export default router;
