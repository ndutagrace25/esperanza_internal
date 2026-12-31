import { Router } from "express";
import * as simaxisRevenueController from "../controllers/simaxisRevenueController.js";
import { authorize } from "../middleware/authorize.js";

const router = Router();

// Our share of Simaxis revenue is director-only
router.use(authorize("DIRECTOR"));

router.get("/summary", simaxisRevenueController.getSummary);
router.get("/by-day", simaxisRevenueController.getByDay);
router.get("/earnings", simaxisRevenueController.getEarnings);
router.get("/payments", simaxisRevenueController.getPayments);

export default router;
