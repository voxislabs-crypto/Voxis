import { Router } from "express";

import {
  approveVisualObservationHandler,
  deleteVisualObservationHandler,
  draftVisualObservationHandler,
  listVisualObservationsHandler,
} from "../controllers/visualMemoryController.js";
import { requireAuth } from "../middleware/requireAuth.js";

const router = Router();

router.get("/observations", requireAuth, listVisualObservationsHandler);
router.post("/draft", requireAuth, draftVisualObservationHandler);
router.post("/approve", requireAuth, approveVisualObservationHandler);
router.delete("/observations/:id", requireAuth, deleteVisualObservationHandler);

export default router;
