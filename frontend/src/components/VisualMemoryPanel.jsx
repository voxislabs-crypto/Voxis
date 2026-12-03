import { useEffect, useMemo, useRef, useState } from "react";
import { useAuthFetch } from "../hooks/useAuthFetch.js";
import { selectVisionFrames } from "../lib/visionFrameQuality.js";
import { extractEnrollmentDescriptor, REQUIRED_SELF_SAMPLES } from "../lib/visualIdentity.js";

async function readResponse(response) {
  let payload;
  try {
    payload = await response.json();
  } catch (error) {
    throw new Error(`Visual memory server returned invalid JSON (${response.status}).`, { cause: error });
  }
  if (!response.ok) {
    throw new Error(payload.error || `Visual memory request failed (${response.status}).`);
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Visual memory server returned an invalid response.");
  }
  return payload;
}

export default function VisualMemoryPanel({
  frames = [],
  personalityId,
  onIdentityProfileChange = () => {},
  autoMemoryEnabled = false,
  onAutoMemoryChange = () => {},
  onReportError = () => {},
}) {
  const authFetch = useAuthFetch();
  const reportErrorRef = useRef(onReportError);
  reportErrorRef.current = onReportError;
  const [draft, setDraft] = useState(null);
  const [observations, setObservations] = useState([]);
  const [identitySamples, setIdentitySamples] = useState([]);
  const [identityReady, setIdentityReady] = useState(false);
  const [identityMaxSamples, setIdentityMaxSamples] = useState(5);
  const [busy, setBusy] = useState("");
  const [expanded, setExpanded] = useState(false);

  function reportError(message) {
    const text = String(message || "").trim();
    if (text) reportErrorRef.current(text);
  }
  const latestFrame = useMemo(
    () => selectVisionFrames(frames, 1).selected[0] || null,
    [frames],
  );

  useEffect(() => {
    let cancelled = false;
    setDraft(null);
    setObservations([]);
    if (!personalityId) return undefined;

    const refreshObservations = () => {
      authFetch(`/api/visual-memory/observations?personalityId=${encodeURIComponent(personalityId)}`)
        .then(readResponse)
        .then((payload) => {
          if (!cancelled) setObservations(Array.isArray(payload.observations) ? payload.observations : []);
        })
        .catch((requestError) => {
          if (!cancelled) reportErrorRef.current(requestError.message || "Could not load visual observations.");
        });
    };
    refreshObservations();
    const handleAutomaticMemorySaved = (event) => {
      if (event.detail?.personalityId === personalityId) refreshObservations();
    };
    window.addEventListener("voxis-visual-memory-saved", handleAutomaticMemorySaved);

    authFetch(`/api/visual-memory/identity?personalityId=${encodeURIComponent(personalityId)}`)
      .then(readResponse)
      .then((payload) => {
        if (cancelled) return;
        if (!Array.isArray(payload.samples)) {
          throw new Error("Visual identity server returned an invalid profile.");
        }
        setIdentitySamples(payload.samples);
        setIdentityReady(payload.ready === true);
        setIdentityMaxSamples(Number(payload.maxSamples) || 5);
      })
      .catch((requestError) => {
        if (!cancelled) reportErrorRef.current(requestError.message || "Could not load the local identity profile.");
      });

    return () => {
      cancelled = true;
      window.removeEventListener("voxis-visual-memory-saved", handleAutomaticMemorySaved);
    };
  }, [authFetch, personalityId]);

  async function enrollSelfReference() {
    if (!latestFrame || busy || identitySamples.length >= identityMaxSamples) return;
    if (!window.confirm(
      "Save this camera frame as one of your local face references? The image is saved only under X:\\voxis\\vision\\photos\\profiles\\self. Face matching runs in this browser; event frames are not retained.",
    )) {
      return;
    }

    setBusy("enroll");
    try {
      const descriptor = await extractEnrollmentDescriptor(latestFrame.dataUrl);
      const response = await authFetch("/api/visual-memory/identity/enroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          personalityId,
          consent: true,
          image: latestFrame.dataUrl,
          descriptor,
        }),
      });
      const payload = await readResponse(response);
      setIdentitySamples((current) => [
        ...current,
        { id: payload.sample.id, descriptor, createdAt: payload.sample.createdAt },
      ]);
      setIdentityReady(payload.ready === true);
      setIdentityMaxSamples(Number(payload.maxSamples) || identityMaxSamples);
      onIdentityProfileChange();
    } catch (requestError) {
      reportError(requestError.message || "Could not save your local face reference.");
    } finally {
      setBusy("");
    }
  }

  async function deleteSelfProfile() {
    if (busy || identitySamples.length === 0) return;
    if (!window.confirm(
      "Delete your local identity profile, including its saved reference photos and face descriptors?",
    )) {
      return;
    }

    setBusy("delete-identity");
    try {
      const response = await authFetch(
        `/api/visual-memory/identity?personalityId=${encodeURIComponent(personalityId)}`,
        { method: "DELETE" },
      );
      await readResponse(response);
      setIdentitySamples([]);
      setIdentityReady(false);
      onIdentityProfileChange();
    } catch (requestError) {
      reportError(requestError.message || "Could not delete the local identity profile.");
    } finally {
      setBusy("");
    }
  }

  async function createDraft() {
    if (!latestFrame || busy) return;
    setBusy("draft");
    setDraft(null);
    try {
      const response = await authFetch("/api/visual-memory/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ personalityId, frame: latestFrame.dataUrl }),
      });
      const payload = await readResponse(response);
      setDraft({
        modelDraft: payload.draft,
        content: payload.draft,
        sourceModel: payload.sourceModel || "",
      });
    } catch (requestError) {
      reportError(requestError.message || "Could not draft a visual observation.");
    } finally {
      setBusy("");
    }
  }

  async function approveDraft() {
    if (!draft || busy) return;
    setBusy("approve");
    try {
      const response = await authFetch("/api/visual-memory/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          personalityId,
          modelDraft: draft.modelDraft,
          content: draft.content,
          sourceModel: draft.sourceModel,
          approved: true,
        }),
      });
      const payload = await readResponse(response);
      if (payload.observation) {
        setObservations((current) => [
          payload.observation,
          ...current.filter((item) => item.id !== payload.observation.id),
        ]);
      }
      setDraft(null);
    } catch (requestError) {
      reportError(requestError.message || "Could not save the approved observation.");
    } finally {
      setBusy("");
    }
  }

  async function deleteObservation(id) {
    if (busy) return;
    if (!window.confirm("Delete this approved visual observation?")) return;
    setBusy(`delete-${id}`);
    try {
      const response = await authFetch(
        `/api/visual-memory/observations/${encodeURIComponent(id)}?personalityId=${encodeURIComponent(personalityId)}`,
        { method: "DELETE" },
      );
      await readResponse(response);
      setObservations((current) => current.filter((item) => item.id !== id));
    } catch (requestError) {
      reportError(requestError.message || "Could not delete the observation.");
    } finally {
      setBusy("");
    }
  }

  return (
    <section
      className="visual-memory-panel"
      aria-label="Visual memory"
      style={{
        margin: "10px 0 16px",
        padding: "10px 14px",
        border: "1px solid rgba(98, 231, 245, 0.2)",
        borderRadius: 12,
        background: "rgba(8, 15, 29, 0.72)",
        color: "#e9f1ff",
        alignSelf: "start",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <strong style={{ fontSize: 12, letterSpacing: "0.08em", textTransform: "uppercase" }}>
          Visual memory
        </strong>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ color: "#8998b2", fontSize: 11 }}>
            {observations.length > 0
              ? `${observations.length} saved`
              : autoMemoryEnabled
                ? "Auto-memory on"
                : "No saved notes"}
          </span>
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
            style={{ padding: "6px 10px", cursor: "pointer" }}
          >
            {expanded ? "Hide" : "Show"}
          </button>
        </div>
      </div>
      {expanded && (
        <div
          id="visual-memory-body"
          style={{ marginTop: 10, maxHeight: "min(55vh, 520px)", overflowY: "auto", paddingRight: 4 }}
        >
          <button
            type="button"
            disabled={!latestFrame || Boolean(busy)}
            onClick={() => void createDraft()}
            style={{ marginBottom: 10, padding: "6px 10px", cursor: latestFrame && !busy ? "pointer" : "not-allowed" }}
          >
            {busy === "draft" ? "Drafting…" : "Draft from latest frame"}
          </button>
          <p style={{ margin: "0 0 10px", color: "#aab8cf", fontSize: 12 }}>
            Live frames are temporary. Drafting sends one selected frame to the configured vision model; only text you approve is stored as a visual note.
          </p>

      <label style={{ display: "flex", alignItems: "flex-start", gap: 8, marginBottom: 12, fontSize: 12 }}>
        <input
          type="checkbox"
          checked={autoMemoryEnabled}
          onChange={(event) => onAutoMemoryChange(event.target.checked)}
          style={{ marginTop: 2 }}
        />
        <span>
          Automatically remember useful moments while Vision is armed. Motion-triggered frames are analyzed by your configured vision provider at most once every 30 seconds; high-confidence summaries are kept as text for 30 days, and the source frames are discarded.
        </span>
      </label>

      <div
        style={{
          display: "grid",
          gap: 7,
          marginBottom: 12,
          padding: 10,
          border: "1px solid rgba(98, 231, 245, 0.14)",
          borderRadius: 9,
          background: "rgba(98, 231, 245, 0.035)",
        }}
      >
        <strong style={{ fontSize: 12 }}>Recognize me (local)</strong>
        <span style={{ color: "#aab8cf", fontSize: 12 }}>
          Enroll three clear frames from different angles. Face matching runs on this device. Only frames you explicitly enroll are saved as JPEGs under X:\voxis\vision\photos; other people stay unidentified.
        </span>
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <button
            type="button"
            disabled={!latestFrame || Boolean(busy) || identitySamples.length >= identityMaxSamples}
            onClick={() => void enrollSelfReference()}
          >
            {busy === "enroll"
              ? "Saving local reference…"
              : `Enroll current frame (${identitySamples.length}/${identityMaxSamples})`}
          </button>
          <span role="status" style={{ color: identityReady ? "#8de8b8" : "#aab8cf", fontSize: 11 }}>
            {identityReady
              ? "Local matching active"
              : `${Math.max(0, REQUIRED_SELF_SAMPLES - identitySamples.length)} more reference${REQUIRED_SELF_SAMPLES - identitySamples.length === 1 ? "" : "s"} needed`}
          </span>
          {identitySamples.length > 0 && (
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => void deleteSelfProfile()}
            >
              {busy === "delete-identity" ? "Deleting…" : "Delete my profile"}
            </button>
          )}
        </div>
      </div>

      {draft && (
        <div style={{ display: "grid", gap: 8, marginBottom: 12 }}>
          <label htmlFor="visual-memory-draft" style={{ fontSize: 12, color: "#c5d2e8" }}>
            Review or edit the observation
          </label>
          <textarea
            id="visual-memory-draft"
            value={draft.content}
            maxLength={500}
            rows={3}
            onChange={(event) => setDraft((current) => ({ ...current, content: event.target.value }))}
            style={{ width: "100%", resize: "vertical", padding: 8 }}
          />
          {draft.sourceModel && (
            <span style={{ color: "#8998b2", fontSize: 11 }}>Drafted by {draft.sourceModel}</span>
          )}
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" disabled={!draft.content.trim() || Boolean(busy)} onClick={() => void approveDraft()}>
              {busy === "approve" ? "Saving…" : "Approve and save"}
            </button>
            <button type="button" disabled={Boolean(busy)} onClick={() => setDraft(null)}>
              Reject draft
            </button>
          </div>
        </div>
      )}

      {observations.length > 0 && (
        <ul style={{ display: "grid", gap: 8, margin: 0, paddingLeft: 18 }}>
          {observations.map((observation) => (
            <li key={observation.id} style={{ color: "#d9e4f5", fontSize: 12 }}>
              <span>{observation.content}</span>
              <span style={{ display: "block", marginTop: 3, color: "#8998b2", fontSize: 10 }}>
                {observation.recordKind === "event"
                  ? `Automatically captured · expires ${observation.expiresAt
                    ? new Date(observation.expiresAt).toLocaleDateString()
                    : "after 30 days"}`
                  : "User-approved · no automatic expiry"}
              </span>
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => void deleteObservation(observation.id)}
                aria-label={`Delete visual observation ${observation.id}`}
                style={{ marginLeft: 8 }}
              >
                {busy === `delete-${observation.id}` ? "Deleting…" : "Delete"}
              </button>
            </li>
          ))}
        </ul>
      )}
        </div>
      )}
    </section>
  );
}
