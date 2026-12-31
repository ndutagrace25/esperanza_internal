import { Router } from "express";
import * as potentialClientController from "../controllers/potentialClientController.js";
import { authorize } from "../middleware/authorize.js";

const router = Router();

// Everything here is director-only
router.use(authorize("DIRECTOR"));

router.get("/", potentialClientController.getAll);
router.post("/", potentialClientController.create);
router.patch("/:id", potentialClientController.update);
router.post("/:id/archive", potentialClientController.archive);
router.post("/:id/restore", potentialClientController.restore);
router.post("/:id/convert", potentialClientController.convert);

export default router;
