import { Router } from "express";
import * as analyticsController from "../controllers/analyticsController.js";
import { authorize } from "../middleware/authorize.js";

const router = Router();

// Business analytics are director-only
router.get("/", authorize("DIRECTOR"), analyticsController.getReport);

export default router;
