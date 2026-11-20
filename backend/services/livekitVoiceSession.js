// Compatibility re-export for the live-call session turn contract.
// Phase C: the turn coordinator implementation moved into the frontend live-call
// module at frontend/src/voice/live-call/VoiceSessionCoordinator.js. This module
// keeps the historical backend-side import path working for existing consumers
// and tests without duplicating any coordinator logic.

export * from "../../frontend/src/voice/live-call/VoiceSessionCoordinator.js";
