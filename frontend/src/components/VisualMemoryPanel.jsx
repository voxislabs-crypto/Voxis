import { useEffect, useMemo, useState } from "react";
import { useAuthFetch } from "../hooks/useAuthFetch.js";
import { selectVisionFrames } from "../lib/visionFrameQuality.js";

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

export default function VisualMemoryPanel({ frames = [], personalityId }) {
  const authFetch = useAuthFetch();
  const [draft, setDraft] = useState(null);
  const [observations, setObservations] = useState([]);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const latestFrame = useMemo(
    () => selectVisionFrames(frames, 1).selected[0] || null,
    [frames],
  );

  useEffect(() => {
    let cancelled = false;
    setDraft(null);
    setObservations([]);
    setError("");
    if (!personalityId) return undefined;

    authFetch(`/api/visual-memory/observations?personalityId=${encodeURIComponent(personalityId)}`)
      .then(readResponse)
      .then((payload) => {
        if (!cancelled) setObservations(Array.isArray(payload.observations) ? payload.observations : []);
      })
      .catch((requestError) => {
        if (!cancelled) setError(requestError.message || "Could not load visual observations.");
      });

    return () => {
      cancelled = true;
    };
  }, [authFetch, personalityId]);

  async function createDraft() {
    if (!latestFrame || busy) return;
    setBusy("draft");
    setError("");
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
      setError(requestError.message || "Could not draft a visual observation.");
    } finally {
      setBusy("");
    }
  }

  async function approveDraft() {
    if (!draft || busy) return;
    setBusy("approve");
    setError("");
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
      setError(requestError.message || "Could not save the approved observation.");
    } finally {
      setBusy("");
    }
  }

  async function deleteObservation(id) {
    if (busy) return;
    if (!window.confirm("Delete this approved visual observation?")) return;
    setBusy(`delete-${id}`);
    setError("");
    try {
      const response = await authFetch(
        `/api/visual-memory/observations/${encodeURIComponent(id)}?personalityId=${encodeURIComponent(personalityId)}`,
        { method: "DELETE" },
      );
      await readResponse(response);
      setObservations((current) => current.filter((item) => item.id !== id));
    } catch (requestError) {
      setError(requestError.message || "Could not delete the observation.");
    } finally {
      setBusy("");
    }
  }

  return (
    <section
      aria-label="Visual memory"
      style={{
        margin: "10px 0 16px",
        padding: "12px 14px",
        border: "1px solid rgba(98, 231, 245, 0.2)",
        borderRadius: 12,
        background: "rgba(8, 15, 29, 0.72)",
        color: "#e9f1ff",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <strong style={{ fontSize: 12, letterSpacing: "0.08em", textTransform: "uppercase" }}>
          Visual memory
        </strong>
        <button
          type="button"
          disabled={!latestFrame || Boolean(busy)}
          onClick={() => void createDraft()}
          style={{ padding: "6px 10px", cursor: latestFrame && !busy ? "pointer" : "not-allowed" }}
        >
          {busy === "draft" ? "Drafting…" : "Draft from latest frame"}
        </button>
      </div>
      <p style={{ margin: "7px 0 10px", color: "#aab8cf", fontSize: 12 }}>
        Drafting sends one selected frame to the currently selected chat model. Images are not saved; only text you approve is stored for this persona.
      </p>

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

      {error && <p role="alert" style={{ margin: "8px 0", color: "#ffaaaa", fontSize: 12 }}>{error}</p>}

      {observations.length > 0 && (
        <ul style={{ display: "grid", gap: 8, margin: 0, paddingLeft: 18 }}>
          {observations.map((observation) => (
            <li key={observation.id} style={{ color: "#d9e4f5", fontSize: 12 }}>
              <span>{observation.content}</span>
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
    </section>
  );
}
