import { Router } from "express";
import * as quotationController from "../controllers/quotationController.js";
import { authorize } from "../middleware/authorize.js";
import { fileBody } from "../middleware/fileBody.js";

const router = Router();

// Everything here is director-only
router.use(authorize("DIRECTOR"));

router.get("/", quotationController.getAll);
router.get("/previous-terms", quotationController.getPreviousTerms);
router.post("/", quotationController.create);
router.patch("/:id", quotationController.update);
router.delete("/:id", quotationController.remove);
router.get("/:id/pdf", quotationController.downloadPdf);
router.post("/:id/email", quotationController.sendEmail);
router.post("/:id/signed-document", fileBody, quotationController.uploadSigned);
router.post("/:id/status", quotationController.setStatus);
router.post("/:id/convert-to-sale", quotationController.convertToSale);

export default router;
