import { Router } from "express";

import { internalChatHandler } from "../controllers/internalChatController.js";
import {
  internalContextHandler,
  internalRoundHandler,
} from "../controllers/internalContextController.js";
import {
  voiceAudioHandler,
  voiceDeliveryAckHandler,
  legacyVoiceTurnHandler,
  requireTrackedVoiceTurn,
  voiceTurnHandler,
} from "../controllers/voiceTurnController.js";
import { requireInternalAuth } from "../middleware/requireInternalAuth.js";

const router = Router();

router.post("/chat", requireInternalAuth, internalChatHandler);
router.post("/context", requireInternalAuth, internalContextHandler);
router.post("/round", requireInternalAuth, internalRoundHandler);
router.post("/voice-turn", requireInternalAuth, requireTrackedVoiceTurn, voiceTurnHandler);
router.post("/voice-turn/legacy", requireInternalAuth, legacyVoiceTurnHandler);
router.post("/voice-turn/delivery", requireInternalAuth, voiceDeliveryAckHandler);
router.get("/voice-audio/:id", requireInternalAuth, voiceAudioHandler);

export default router;
