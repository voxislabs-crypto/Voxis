import { Router } from "express";

import { chatHandler } from "../controllers/chatController.js";
import { transcribeAudioHandler } from "../controllers/sttController.js";
import {
	authenticatedVoiceAudioHandler,
	authenticatedVoiceDeliveryAckHandler,
	authenticatedVoiceTurnHandler,
	requireTrackedVoiceTurn,
} from "../controllers/voiceTurnController.js";
import { requireAuth } from "../middleware/requireAuth.js";

const router = Router();

router.post("/chat", requireAuth, chatHandler);
router.post("/stt/transcribe", requireAuth, transcribeAudioHandler);
router.post("/voice-turn", requireAuth, requireTrackedVoiceTurn, authenticatedVoiceTurnHandler);
router.post("/voice-turn/delivery", requireAuth, authenticatedVoiceDeliveryAckHandler);
router.get("/voice-audio/:id", requireAuth, authenticatedVoiceAudioHandler);

export default router;
