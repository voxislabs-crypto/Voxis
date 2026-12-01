import { Router } from "express";

import {
  approveVisualObservationHandler,
  deleteVisualObservationHandler,
  draftVisualObservationHandler,
  deleteSelfVisualIdentityHandler,
  enrollSelfVisualIdentityHandler,
  listVisualObservationsHandler,
  listSelfVisualIdentityHandler,
  recordAutomaticVisualEventHandler,
} from "../controllers/visualMemoryController.js";
import { requireAuth } from "../middleware/requireAuth.js";

const router = Router();

router.get("/observations", requireAuth, listVisualObservationsHandler);
router.post("/draft", requireAuth, draftVisualObservationHandler);
router.post("/approve", requireAuth, approveVisualObservationHandler);
router.delete("/observations/:id", requireAuth, deleteVisualObservationHandler);
router.get("/identity", requireAuth, listSelfVisualIdentityHandler);
router.post("/identity/enroll", requireAuth, enrollSelfVisualIdentityHandler);
router.delete("/identity", requireAuth, deleteSelfVisualIdentityHandler);
router.post("/events", requireAuth, recordAutomaticVisualEventHandler);

export default router;
