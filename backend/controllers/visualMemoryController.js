import {
  getAuthenticatedActor,
  resolveOwnedPersona,
} from "../gatekeeper/authorization.js";
import {
  createApprovedVisualObservation,
  deleteVisualObservation,
  listVisualObservations,
} from "../models/visualMemoryModel.js";
import { draftVisualObservation } from "../services/visualMemoryService.js";

const MAX_OBSERVATION_CHARS = 500;

function requestBody(body) {
  if (body == null) return {};
  if (typeof body !== "object" || Array.isArray(body)) {
    const error = new Error("Request body must be an object.");
    error.statusCode = 400;
    throw error;
  }
  return body;
}

function sendError(res, error, fallbackMessage) {
  const status = Number(error?.statusCode);
  if (Number.isInteger(status) && status >= 400 && status < 500) {
    return res.status(status).json({ error: String(error.message || "Request rejected.") });
  }
  console.warn("[Visual memory] request failed", {
    error: String(error?.message || error || "unknown"),
  });
  return res.status(status >= 500 ? status : 500).json({ error: fallbackMessage });
}

function getOwnedPersona(req, res, rawPersonalityId) {
  const actor = getAuthenticatedActor(req);
  if (!actor) {
    res.status(401).json({ error: "Authentication required." });
    return null;
  }
  const personality = resolveOwnedPersona(req, res, rawPersonalityId);
  return personality ? { actor, personality } : null;
}

export async function draftVisualObservationHandler(req, res) {
  try {
    const body = requestBody(req.body);
    if (!getOwnedPersona(req, res, body.personalityId)) return;
    const draft = await draftVisualObservation(body.frame);
    return res.json(draft);
  } catch (error) {
    return sendError(res, error, "The selected model could not draft a visual observation.");
  }
}

export function approveVisualObservationHandler(req, res) {
  try {
    const body = requestBody(req.body);
    if (body.approved !== true) {
      return res.status(400).json({ error: "Explicit approval is required before saving an observation." });
    }

    const owned = getOwnedPersona(req, res, body.personalityId);
    if (!owned) return;

    if (typeof body.modelDraft !== "string") {
      return res.status(400).json({ error: "modelDraft must be a string." });
    }
    if (typeof body.content !== "string") {
      return res.status(400).json({ error: "content must be a string." });
    }
    const modelDraft = body.modelDraft.replace(/\s+/g, " ").trim();
    const content = body.content.replace(/\s+/g, " ").trim();
    if (!modelDraft || modelDraft.length > MAX_OBSERVATION_CHARS) {
      return res.status(400).json({ error: "modelDraft must be 1 to 500 characters." });
    }
    if (!content || content.length > MAX_OBSERVATION_CHARS) {
      return res.status(400).json({ error: "content must be 1 to 500 characters." });
    }

    const observation = createApprovedVisualObservation({
      userId: owned.actor.localUserId,
      personalityId: owned.personality.id,
      modelDraft,
      content,
      sourceModel: typeof body.sourceModel === "string" ? body.sourceModel : "",
    });
    return res.status(201).json({ observation });
  } catch (error) {
    return sendError(res, error, "The approved visual observation could not be saved.");
  }
}

export function listVisualObservationsHandler(req, res) {
  const owned = getOwnedPersona(req, res, req.query?.personalityId);
  if (!owned) return;
  return res.json({
    observations: listVisualObservations(owned.actor.localUserId, owned.personality.id),
  });
}

export function deleteVisualObservationHandler(req, res) {
  const owned = getOwnedPersona(req, res, req.query?.personalityId);
  if (!owned) return;

  const id = Number(req.params?.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "A valid observation id is required." });
  }
  const deleted = deleteVisualObservation(id, owned.actor.localUserId, owned.personality.id);
  if (!deleted) return res.status(404).json({ error: "Visual observation not found." });
  return res.json({ ok: true });
}
