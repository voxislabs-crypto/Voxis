import {
  getAuthenticatedActor,
  resolveOwnedPersona,
} from "../gatekeeper/authorization.js";
import {
  deleteVisualObservation,
  listVisualObservations,
} from "../models/visualMemoryModel.js";
import {
  deleteVisionObservationRecord,
  listWorkingVisionObservations,
} from "../models/visionObservationModel.js";
import { mapLegacyVisualObservation } from "../services/visionObservation.js";
import {
  createSelfVisualIdentitySample,
  deleteSelfVisualIdentitySamples,
  getSelfVisualIdentityImagePaths,
  listSelfVisualIdentitySamples,
  MAX_VISUAL_IDENTITY_SAMPLES,
  normalizeFaceDescriptor,
} from "../models/visualIdentityModel.js";
import {
  captureAutomaticVisualEvent,
  draftStructuredVisionObservation,
  saveApprovedVisualObservation,
} from "../services/visualMemoryService.js";
import {
  deleteSelfReferenceImage,
  saveSelfReferenceImage,
} from "../services/visualIdentityStore.js";
import {
  createVisionMedia,
  createVisionObservationRecord,
  getVisionMedia,
  deleteVisionMediaRecord,
} from "../models/visionObservationModel.js";
import {
  deleteVisionMedia,
  saveVisionMedia,
} from "../services/visionMediaStore.js";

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
  if (status === 503) {
    return res.status(status).json({ error: String(error.message || fallbackMessage) });
  }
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
    const { observation } = await draftStructuredVisionObservation(body.frame);
    return res.json(observation);
  } catch (error) {
    return sendError(res, error, "The selected model could not draft a visual observation.");
  }
}

export async function storeVisionMediaHandler(req, res) {
  try {
    const body = requestBody(req.body);
    const owned = getOwnedPersona(req, res, body.personalityId);
    if (!owned) return;
    const stored = await saveVisionMedia(body.frame);
    try {
      const media = createVisionMedia({
        userId: owned.actor.localUserId,
        personalityId: owned.personality.id,
        ...stored,
      });
      return res.status(201).json({ media });
    } catch (error) {
      await deleteVisionMedia(stored.relativePath);
      throw error;
    }
  } catch (error) {
    return sendError(res, error, "The vision media could not be stored.");
  }
}

export async function persistVisionObservationHandler(req, res) {
  try {
    const body = requestBody(req.body);
    const owned = getOwnedPersona(req, res, body.personalityId);
    if (!owned) return;
    if (!body.observation || typeof body.observation !== "object" || Array.isArray(body.observation)) {
      res.status(400).json({ error: "A valid structured observation is required." });
      return;
    }
    const mediaId = typeof body.mediaId === "string" ? body.mediaId : null;
    if (mediaId && !getVisionMedia(mediaId, owned.actor.localUserId, owned.personality.id)) {
      res.status(404).json({ error: "The referenced vision media was not found." });
      return;
    }
    const observation = createVisionObservationRecord({
      userId: owned.actor.localUserId,
      personalityId: owned.personality.id,
      mediaId,
      observation: body.observation,
    });
    return res.status(201).json({ observation });
  } catch (error) {
    return sendError(res, error, "The vision observation could not be persisted.");
  }
}

export async function captureVisionObservationHandler(req, res) {
  try {
    const body = requestBody(req.body);
    const owned = getOwnedPersona(req, res, body.personalityId);
    if (!owned) return;
    const stored = await saveVisionMedia(body.frame);
    let media = null;
    try {
      media = createVisionMedia({
        userId: owned.actor.localUserId,
        personalityId: owned.personality.id,
        ...stored,
      });
      const drafted = await draftStructuredVisionObservation(body.frame);
      const observation = createVisionObservationRecord({
        userId: owned.actor.localUserId,
        personalityId: owned.personality.id,
        mediaId: media.id,
        observation: drafted.observation,
      });
      return res.status(201).json({ media, observation, sourceModel: drafted.sourceModel });
    } catch (error) {
      if (media) {
        const removed = deleteVisionMediaRecord(media.id, owned.actor.localUserId, owned.personality.id);
        if (removed) await deleteVisionMedia(removed.relativePath);
      } else {
        await deleteVisionMedia(stored.relativePath);
      }
      throw error;
    }
  } catch (error) {
    return sendError(res, error, "The vision observation could not be captured.");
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

    const observation = saveApprovedVisualObservation({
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
  const legacy = listVisualObservations(owned.actor.localUserId, owned.personality.id)
    .map((row) => ({ ...row, record: mapLegacyVisualObservation(row) }));
  const approved = listWorkingVisionObservations(owned.actor.localUserId, owned.personality.id, 200)
    .filter((row) => row.record?.provenance?.userConfirmed === true)
    .map((row) => ({
      ...row,
      content: row.record.sceneSummary,
      modelDraft: row.record.provenance.modelDraft || "",
      recordKind: "approved",
      sourceType: "vision",
    }));
  return res.json({
    observations: [...approved, ...legacy]
      .sort((left, right) => String(right.createdAt || "").localeCompare(String(left.createdAt || ""))),
  });
}

export function deleteVisualObservationHandler(req, res) {
  const owned = getOwnedPersona(req, res, req.query?.personalityId);
  if (!owned) return;

  const id = String(req.params?.id || "");
  const isStructuredId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
  const legacyId = Number(id);
  if (!isStructuredId && (!Number.isInteger(legacyId) || legacyId <= 0)) {
    return res.status(400).json({ error: "A valid observation id is required." });
  }
  const deleted = isStructuredId
    ? deleteVisionObservationRecord(id, owned.actor.localUserId, owned.personality.id)
    : deleteVisualObservation(legacyId, owned.actor.localUserId, owned.personality.id);
  if (!deleted) return res.status(404).json({ error: "Visual observation not found." });
  return res.json({ ok: true });
}

export function listSelfVisualIdentityHandler(req, res) {
  try {
    const owned = getOwnedPersona(req, res, req.query?.personalityId);
    if (!owned) return;

    const samples = listSelfVisualIdentitySamples(owned.actor.localUserId);
    return res.json({
      samples,
      ready: samples.length >= 3,
      maxSamples: MAX_VISUAL_IDENTITY_SAMPLES,
    });
  } catch (error) {
    return sendError(res, error, "The local visual identity profile could not be loaded.");
  }
}

export async function enrollSelfVisualIdentityHandler(req, res) {
  try {
    const body = requestBody(req.body);
    const owned = getOwnedPersona(req, res, body.personalityId ?? req.query?.personalityId);
    if (!owned) return;
    if (body.consent !== true) {
      return res.status(400).json({ error: "Explicit consent is required to save this reference image." });
    }
    if (!normalizeFaceDescriptor(body.descriptor)) {
      return res.status(400).json({ error: "A valid local face descriptor is required." });
    }

    const currentSamples = listSelfVisualIdentitySamples(owned.actor.localUserId);
    if (currentSamples.length >= MAX_VISUAL_IDENTITY_SAMPLES) {
      return res.status(409).json({
        error: `The self profile already has ${MAX_VISUAL_IDENTITY_SAMPLES} reference images.`,
      });
    }

    const imagePath = await saveSelfReferenceImage(body.image);
    try {
      const sample = createSelfVisualIdentitySample({
        userId: owned.actor.localUserId,
        descriptor: body.descriptor,
        imagePath,
        consentAt: new Date().toISOString(),
      });
      const sampleCount = currentSamples.length + 1;
      return res.status(201).json({
        sample: { id: sample.id, createdAt: sample.consentAt },
        sampleCount,
        ready: sampleCount >= 3,
        maxSamples: MAX_VISUAL_IDENTITY_SAMPLES,
      });
    } catch (error) {
      await deleteSelfReferenceImage(imagePath);
      throw error;
    }
  } catch (error) {
    return sendError(res, error, "The self-reference image could not be saved locally.");
  }
}

export async function recordAutomaticVisualEventHandler(req, res) {
  try {
    const body = requestBody(req.body);
    const owned = getOwnedPersona(req, res, body.personalityId);
    if (!owned) return;
    if (body.backgroundConsent !== true) {
      return res.status(400).json({ error: "Explicit background visual-memory consent is required." });
    }
    if (typeof body.context !== "string" || body.context.length > 500) {
      return res.status(400).json({ error: "Visual-event context must be a string of 500 characters or fewer." });
    }

    const observation = await captureAutomaticVisualEvent({
      frame: {
        dataUrl: body.frame,
        localIdentity: body.localIdentity ?? null,
      },
      userMessage: body.context,
      userId: owned.actor.localUserId,
      personalityId: owned.personality.id,
    });
    return res.json({
      saved: Boolean(observation),
      observationId: observation?.id ?? null,
    });
  } catch (error) {
    return sendError(res, error, "The automatic visual event could not be processed.");
  }
}

export async function deleteSelfVisualIdentityHandler(req, res) {
  try {
    const body = requestBody(req.body);
    const owned = getOwnedPersona(req, res, body.personalityId ?? req.query?.personalityId);
    if (!owned) return;

    const rows = getSelfVisualIdentityImagePaths(owned.actor.localUserId);
    if (!rows.length) return res.json({ ok: true, deleted: 0 });
    for (const row of rows) {
      await deleteSelfReferenceImage(row.imagePath);
    }
    const deleted = deleteSelfVisualIdentitySamples(
      owned.actor.localUserId,
      rows.map((row) => row.id),
    );
    return res.json({ ok: true, deleted });
  } catch (error) {
    return sendError(res, error, "The local visual identity profile could not be deleted.");
  }
}
