import { Router } from "express";
import { requireAuth } from "../middleware/requireAuth.js";
import {
  archivePersonaV2WorkspaceHandler,
  appendPersonaV2WorkspaceConversationHandler,
  applyPersonaV2WorkspaceHandler,
  authorizePersonaV2WorkspaceHandler,
  createPersonaV2WorkspaceHandler,
  getPersonaV2WorkspaceHandler,
  listPersonaV2WorkspacesHandler,
  savePersonaV2WorkspaceDraftHandler,
  validatePersonaV2WorkspaceHandler,
} from "../controllers/personaV2WorkspaceController.js";

const router = Router();

router.post("/workspaces", requireAuth, createPersonaV2WorkspaceHandler);
router.get("/workspaces", requireAuth, listPersonaV2WorkspacesHandler);
router.get("/workspaces/:workspaceId", requireAuth, getPersonaV2WorkspaceHandler);
router.post("/workspaces/:workspaceId/conversation", requireAuth, appendPersonaV2WorkspaceConversationHandler);
router.put("/workspaces/:workspaceId/draft", requireAuth, savePersonaV2WorkspaceDraftHandler);
router.post("/workspaces/:workspaceId/validate", requireAuth, validatePersonaV2WorkspaceHandler);
router.post("/workspaces/:workspaceId/authorize", requireAuth, authorizePersonaV2WorkspaceHandler);
router.post("/workspaces/:workspaceId/apply", requireAuth, applyPersonaV2WorkspaceHandler);
router.post("/workspaces/:workspaceId/archive", requireAuth, archivePersonaV2WorkspaceHandler);

export default router;
