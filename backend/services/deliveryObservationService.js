import db from "../db/db.js";

const UNKNOWN = "unknown";

function evidence(source, status, details = {}) {
  return Object.freeze({
    source,
    status,
    observedAt: new Date().toISOString(),
    details: Object.freeze(structuredClone(details)),
  });
}

function field(status, evidenceItem) {
  return Object.freeze({ status, evidence: evidenceItem });
}

function freezeSnapshot(snapshot) {
  return Object.freeze(structuredClone(snapshot));
}

function normalizeTextPersistence(rawStatus) {
  if (rawStatus === "complete") return "completed";
  if (rawStatus === "partial") return "partial";
  return "unknown";
}

function normalizeVoiceLedgerStatus(rawStatus) {
  const statuses = {
    accepted: "accepted",
    delivery_queued: "queued",
    generated: "generation_completed",
    partially_delivered: "partial",
    completed: "completed",
    interrupted: "interrupted",
    cancelled: "cancelled",
    aborted: "aborted",
    failed: "failed",
  };
  if (typeof rawStatus !== "string" || !Object.hasOwn(statuses, rawStatus)) return "unknown";
  return statuses[rawStatus];
}

function runtimeVoiceTerminal(runtimeName, reason) {
  if (runtimeName === "turn_complete") return "completed";
  if (runtimeName === "cancelled") return reason === "interrupted" ? "interrupted" : "cancelled";
  if (runtimeName === "error") return "failed";
  return null;
}

function evidenceConsistency({ runtimeName, runtimeStatus, durableStatus, durableAvailable, malformedSegments = false }) {
  if (malformedSegments) return "unavailable";
  if (!runtimeName && !durableAvailable) return "unavailable";
  if (!runtimeName || !durableAvailable) return "incomplete";

  const normalizedRuntime = runtimeStatus || runtimeVoiceTerminal(runtimeName);
  const normalizedDurable = durableStatus;
  if (!normalizedRuntime || !normalizedDurable) return "incomplete";

  const terminalStates = new Set(["completed", "interrupted", "cancelled", "aborted", "failed"]);
  const inProgressStates = new Set(["accepted", "queued", "generation_completed", "partial", "unknown"]);

  if (inProgressStates.has(normalizedDurable) && normalizedRuntime === "completed") {
    return normalizedDurable === "partial" || normalizedDurable === "generation_completed" ? "consistent" : "incomplete";
  }
  if (terminalStates.has(normalizedRuntime) && terminalStates.has(normalizedDurable)
    && normalizedRuntime !== normalizedDurable
    && !(normalizedRuntime === "cancelled" && normalizedDurable === "partial")
    && !(normalizedRuntime === "interrupted" && normalizedDurable === "partial")) {
    return "conflicting";
  }
  if (terminalStates.has(normalizedRuntime) && normalizedDurable === "partial") {
    return normalizedRuntime === "cancelled" || normalizedRuntime === "interrupted" ? "consistent" : "incomplete";
  }
  return "consistent";
}

export function createDeliveryObservationService(database = db) {
  function readTextAssistantMessage(chatMessageId) {
    if (!Number.isInteger(chatMessageId) || chatMessageId <= 0) return null;
    return database.prepare(`
      SELECT id, personalityId, role, content, userId, deliveryStatus, createdAt
      FROM chat_messages
      WHERE id = ? AND role = 'assistant'
    `).get(chatMessageId);
  }

  function observeTextDelivery({ turnId, chatMessageId = null, runtimeEvent = null } = {}) {
    const observedAt = new Date().toISOString();
    const assistant = readTextAssistantMessage(chatMessageId);
    const eventName = runtimeEvent?.event || null;
    const runtimeEvidence = eventName
      ? evidence("text_sse", eventName, {
        terminal: ["done", "error", "final", "cancelled"].includes(eventName),
        reason: runtimeEvent?.reason ?? null,
      })
      : evidence("text_sse", "missing", {});

    let generationStatus = UNKNOWN;
    if (eventName === "done" || eventName === "final") generationStatus = "completed";
    else if (eventName === "error") generationStatus = "failed";
    else if (eventName === "cancelled") generationStatus = "cancelled";

    const rawPersistence = assistant?.deliveryStatus;
    const persistenceStatus = assistant
      ? normalizeTextPersistence(rawPersistence)
      : "unknown";

    let deliveryStatus = "unknown";
    if (["error", "cancelled"].includes(eventName)) {
      deliveryStatus = eventName === "cancelled" && runtimeEvent?.reason === "interrupted"
        ? "interrupted"
        : eventName === "error" ? "failed" : "cancelled";
    } else if (eventName === "done" || eventName === "final") {
      deliveryStatus = "not_observable";
    }

    let consistency = "unavailable";
    if (eventName && assistant) {
      const runtimeTerminal = eventName === "error" ? "failed"
        : eventName === "cancelled"
          ? (runtimeEvent?.reason === "interrupted" ? "interrupted" : "cancelled")
          : null;
      if (runtimeTerminal === "cancelled" || runtimeTerminal === "interrupted") {
        consistency = persistenceStatus === "partial" ? "consistent" : "incomplete";
      } else if (runtimeTerminal && persistenceStatus === "completed") consistency = "conflicting";
      else if (runtimeTerminal || persistenceStatus === "unknown") consistency = "incomplete";
      else consistency = "consistent";
    } else if (eventName || assistant) consistency = "incomplete";

    return freezeSnapshot({
      turnId: typeof turnId === "string" ? turnId : null,
      channel: "text",
      observedAt,
      evidenceConsistency: consistency,
      generation: field(generationStatus, runtimeEvidence),
      delivery: field(deliveryStatus, evidence("text_sse", deliveryStatus, {
        reason: runtimeEvent?.reason ?? null,
        acknowledgement: "not_observable",
      })),
      acknowledgement: field("not_observable", evidence("text_sse", "not_observable", {})),
      persistence: field(persistenceStatus, assistant
        ? evidence("chat_messages", "available", {
          messageId: assistant.id,
          deliveryStatus: rawPersistence,
        })
        : evidence("chat_messages", "missing", {})),
    });
  }

  function observeVoiceDelivery({ turnId, ownerId = null, runtimeEvent = null } = {}) {
    if (typeof turnId !== "string" || !turnId.trim()) {
      throw new TypeError("A voice delivery observation requires a turnId.");
    }
    const observedAt = new Date().toISOString();
    const row = database.prepare(`
      SELECT turnId, ownerId, personalityId, userMessageId, assistantMessageId,
             segments, acknowledged, generationFinished, turnStatus, generatedText, createdAt
      FROM voice_delivery_turns
      WHERE turnId = ? AND ownerId IS ?
    `).get(turnId, ownerId);

    let segmentError = null;
    let segments = null;
    if (row) {
      try {
        const parsed = JSON.parse(row.segments);
        if (!Array.isArray(parsed)) throw new TypeError("segments is not an array");
        segments = parsed;
      } catch (error) {
        segmentError = String(error?.message || "Malformed segment JSON");
      }
    }

    const acknowledgedRaw = row?.acknowledged;
    const acknowledgedValid = typeof acknowledgedRaw === "number" && Number.isInteger(acknowledgedRaw)
      ? acknowledgedRaw
      : null;
    const segmentCountValid = segments !== null && segments.length >= 0;
    const generationFinished = row?.generationFinished === 1;
    const runtimeName = runtimeEvent?.event || null;
    const runtimeEvidence = runtimeName
      ? evidence("voice_ndjson", runtimeName, {
        terminal: ["turn_complete", "cancelled", "error"].includes(runtimeName),
        reason: runtimeEvent?.reason ?? null,
      })
      : evidence("voice_ndjson", "missing", {});

    let generationStatus = UNKNOWN;
    if (row?.generationFinished === 1) generationStatus = "completed";
    else if (["cancelled", "error"].includes(runtimeName)) {
      generationStatus = runtimeName === "error" ? "failed" : "cancelled";
    }

    const rawLedgerStatus = row?.turnStatus ?? null;
    const ledgerStatus = row ? normalizeVoiceLedgerStatus(rawLedgerStatus) : "unknown";
    const runtimeTerminalStatus = runtimeVoiceTerminal(runtimeName, runtimeEvent?.reason);

    let deliveryStatus = ledgerStatus;
    if (!row) deliveryStatus = runtimeTerminalStatus || "unknown";

    let acknowledgementStatus = "unknown";
    if (segmentError) acknowledgementStatus = "unavailable";
    else if (row && segmentCountValid) {
      if (acknowledgedValid == null || acknowledgedValid < 0) acknowledgementStatus = "invalid";
      else if (acknowledgedValid > segments.length) acknowledgementStatus = "invalid";
      else if (segments.length === 0 && acknowledgedValid === 0) acknowledgementStatus = "none";
      else if (acknowledgedValid === 0) acknowledgementStatus = "none";
      else if (acknowledgedValid < segments.length) acknowledgementStatus = "partial";
      else acknowledgementStatus = "completed";
    }

    let persistenceStatus = "unknown";
    let persistenceEvidence = evidence("chat_messages", "missing", {});
    if (row?.assistantMessageId) {
      const message = database.prepare(`
        SELECT id, role, content, deliveryStatus, createdAt
        FROM chat_messages
        WHERE id = ? AND role = 'assistant'
      `).get(row.assistantMessageId);
      if (message) {
        persistenceStatus = normalizeTextPersistence(message.deliveryStatus);
        persistenceEvidence = evidence("chat_messages", "available", {
          messageId: message.id,
          deliveryStatus: message.deliveryStatus,
        });
      }
    } else if (row) {
      persistenceStatus = "none";
      persistenceEvidence = evidence("chat_messages", "available", { assistantMessageId: null });
    }

    const consistency = evidenceConsistency({
      runtimeName,
      runtimeStatus: runtimeTerminalStatus,
      durableStatus: ledgerStatus,
      durableAvailable: Boolean(row),
      malformedSegments: Boolean(segmentError),
    });

    return freezeSnapshot({
      turnId,
      channel: "voice",
      observedAt,
      evidenceConsistency: consistency,
      generation: field(generationStatus, row
        ? evidence("voice_delivery_ledger", generationFinished ? "completed" : "not_finished", {
          generationFinished,
          rawGenerationFinished: row.generationFinished,
        })
        : evidence("voice_delivery_ledger", "missing", {})),
      delivery: field(deliveryStatus, row
        ? evidence("voice_delivery_ledger", row.turnStatus, { rawTurnStatus: rawLedgerStatus })
        : runtimeEvidence),
      acknowledgement: field(acknowledgementStatus, evidence("voice_delivery_ledger", acknowledgementStatus, {
        acknowledged: acknowledgedRaw,
        segmentCount: segments?.length ?? null,
        segmentsMalformed: Boolean(segmentError),
        segmentError,
      })),
      persistence: field(persistenceStatus, persistenceEvidence),
      evidence: Object.freeze({
        runtime: runtimeEvidence,
        durable: row
          ? evidence("voice_delivery_ledger", "available", { rawTurnStatus: rawLedgerStatus })
          : evidence("voice_delivery_ledger", "missing", {}),
      }),
    });
  }

  return Object.freeze({ observeTextDelivery, observeVoiceDelivery });
}

const defaultObserver = createDeliveryObservationService(db);

export const observeTextDelivery = defaultObserver.observeTextDelivery;
export const observeVoiceDelivery = defaultObserver.observeVoiceDelivery;
