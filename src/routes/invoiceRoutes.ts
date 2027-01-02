import { Router } from "express";
import * as invoiceController from "../controllers/invoiceController.js";
import { authorize } from "../middleware/authorize.js";
import { fileBody } from "../middleware/fileBody.js";

const router = Router();

// Everything here is director-only
router.use(authorize("DIRECTOR"));

router.get("/", invoiceController.getAll);
router.post("/", invoiceController.create);
router.patch("/:id", invoiceController.updateDescription);
router.get("/:id/pdf", invoiceController.downloadPdf);
router.post("/:id/email", invoiceController.sendEmail);
router.post("/:id/signed-document", fileBody, invoiceController.uploadSigned);
router.post("/:id/void", invoiceController.voidInvoice);

export default router;
