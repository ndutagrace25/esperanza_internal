import { Router } from "express";
import * as clientDomainController from "../controllers/clientDomainController.js";
import { authorize } from "../middleware/authorize.js";

const router = Router();

// Everything here is director-only
router.use(authorize("DIRECTOR"));

router.get("/", clientDomainController.getAll);
router.get("/export/pdf", clientDomainController.downloadPdf);
router.get("/export/csv", clientDomainController.downloadCsv);
router.post("/", clientDomainController.create);
router.patch("/:id", clientDomainController.update);

export default router;
