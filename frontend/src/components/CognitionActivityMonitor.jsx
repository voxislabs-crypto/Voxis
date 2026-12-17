import { useCallback, useEffect, useState } from "react";
import { useAuthFetch } from "../hooks/useAuthFetch.js";

const styles = `
  .cognition-monitor {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 16px;
    border: 1px solid rgba(0, 180, 255, 0.16);
    border-radius: 12px;
    background: rgba(10, 17, 31, 0.72);
    color: var(--text);
    max-width: 1100px;
  }
  .cognition-monitor-header, .cognition-monitor-meta, .cognition-monitor-title-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .cognition-monitor-title { margin: 0; font-size: 1rem; font-weight: 700; }
  .cognition-monitor-muted { color: var(--muted); font-size: 0.75rem; }
  .cognition-monitor-pulse {
    display: inline-flex; align-items: center; gap: 7px;
    font-size: 0.75rem; font-weight: 700;
  }
  .cognition-monitor-dot {
    width: 8px; height: 8px; border-radius: 50%;
    background: #8b95a7; display: inline-block;
  }
  .cognition-monitor-dot.running { background: #38d996; box-shadow: 0 0 9px rgba(56,217,150,.65); }
  .cognition-monitor-list { display: flex; flex-direction: column; gap: 8px; }
  .cognition-monitor-item {
    border: 1px solid rgba(120, 145, 180, .18);
    background: rgba(4, 9, 18, .45);
    border-radius: 9px;
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .cognition-monitor-who { font-size: .9rem; font-weight: 700; }
  .cognition-monitor-subject { font-size: .82rem; line-height: 1.45; overflow-wrap: anywhere; }
  .cognition-monitor-chip {
    border: 1px solid rgba(120,145,180,.22);
    border-radius: 999px;
    padding: 3px 8px;
    font-size: .68rem;
    color: var(--muted);
  }
  .cognition-monitor-chip.running { color: #38d996; border-color: rgba(56,217,150,.4); }
  .cognition-monitor-chip.failed { color: #ff8d8d; border-color: rgba(255,100,100,.4); }
  .cognition-monitor-chip.skipped { color: #d6b56e; border-color: rgba(214,181,110,.4); }
  .cognition-monitor-empty { padding: 18px 10px; text-align: center; color: var(--muted); font-size: .8rem; }
  .cognition-monitor-detail { color: var(--muted); font-size: .72rem; line-height: 1.5; }
  .cognition-monitor-button {
    border: 1px solid rgba(0,180,255,.28); border-radius: 7px;
    background: rgba(0,180,255,.08); color: var(--text);
    padding: 6px 10px; cursor: pointer; font-size: .75rem;
  }
  .cognition-monitor-error { color: #ff9999; font-size: .75rem; }
`;

function formatDuration(value) {
  const ms = Math.max(0, Number(value) || 0);
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

function formatTime(value) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export default function CognitionActivityMonitor() {
  const authFetch = useAuthFetch();
  const [items, setItems] = useState([]);
  const [loopStatus, setLoopStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    try {
      const [activityResponse, statusResponse] = await Promise.all([
        authFetch("/api/cognition-loop/activity?limit=60"),
        authFetch("/api/cognition-loop/status"),
      ]);
      if (!activityResponse.ok) throw new Error("Could not load cognition activity.");
      const activity = await activityResponse.json();
      setItems(Array.isArray(activity.items) ? activity.items : []);
      if (statusResponse.ok) setLoopStatus(await statusResponse.json());
      setError("");
    } catch (err) {
      setError(err?.message || "Cognition activity is unavailable.");
    } finally {
      setLoading(false);
    }
  }, [authFetch]);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 10000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const isRunning = Boolean(loopStatus?.running || items.some((item) => item.status === "running"));

  return (
    <>
      <style>{styles}</style>
      <section className="cognition-monitor" aria-label="Cognition activity monitor">
        <div className="cognition-monitor-header">
          <div>
            <h3 className="cognition-monitor-title">Cognitive Activity Monitor</h3>
            <div className="cognition-monitor-muted">Who is reflecting, what they're reflecting on, and which inference node handled it.</div>
          </div>
          <div className="cognition-monitor-title-row">
            <span className="cognition-monitor-pulse">
              <span className={`cognition-monitor-dot ${isRunning ? "running" : ""}`} />
              {isRunning ? "Loop active" : loopStatus?.started ? "Idle" : "Not started"}
            </span>
            <button className="cognition-monitor-button" onClick={refresh}>Refresh</button>
          </div>
        </div>

        <div className="cognition-monitor-meta">
          <span className="cognition-monitor-muted">Last cycle: {formatTime(loopStatus?.lastRunAt)}</span>
          <span className="cognition-monitor-muted">Next cycle: {formatTime(loopStatus?.nextRunAt)}</span>
          <span className="cognition-monitor-muted">Recorded events: {items.length}</span>
        </div>

        {error ? <div className="cognition-monitor-error">{error}</div> : null}
        {loading ? <div className="cognition-monitor-empty">Loading activity…</div> : null}
        {!loading && !error && items.length === 0 ? (
          <div className="cognition-monitor-empty">
            No cognition activity has been recorded yet. This does not prove that no background work is occurring; records begin when instrumented inference calls run.
          </div>
        ) : null}

        <div className="cognition-monitor-list">
          {items.map((item) => (
            <article className="cognition-monitor-item" key={item.activityId}>
              <div className="cognition-monitor-title-row">
                <div className="cognition-monitor-who">
                  {item.personalityName || "Unknown personality"} <span className="cognition-monitor-muted">#{item.personalityId ?? "—"}</span>
                </div>
                <span className={`cognition-monitor-chip ${item.status}`}>{item.status}</span>
              </div>
              <div className="cognition-monitor-subject">{item.subjectSummary || "Subject not recorded"}</div>
              <div className="cognition-monitor-meta">
                <span className="cognition-monitor-chip">{item.stage?.replaceAll("_", " ") || "reflection"}</span>
                <span className="cognition-monitor-chip">{item.provider || "provider unknown"} · {item.model || "model unknown"}</span>
                {item.endpointHost ? <span className="cognition-monitor-chip">{item.endpointHost}</span> : null}
                {item.scopeUserId ? <span className="cognition-monitor-chip">scope #{item.scopeUserId}</span> : null}
                <span className="cognition-monitor-chip">{formatDuration(item.durationMs)}</span>
              </div>
              {item.stage === "decision_outcome" && item.detail?.decision ? (
                <div className="cognition-monitor-detail">Decision: {item.detail.decision}</div>
              ) : null}
              {item.stage === "reflection_outcome" ? (
                <div className="cognition-monitor-detail">
                  Thoughts: {item.detail?.thoughtsGenerated ?? 0} · Open loops: {item.detail?.openLoopsGenerated ?? 0} · Goal candidates: {item.detail?.goalCandidatesGenerated ?? 0} · Memory writes: {item.detail?.memoryWrites ?? 0} · Goals applied: {item.detail?.goalsApplied ?? 0} · Reach-out staged: {item.detail?.reachOutCandidateStaged ? "yes" : "no"} · Delivered: {item.detail?.reachOutDelivered ? "yes" : "no"}
                </div>
              ) : null}
              <div className="cognition-monitor-meta">
                <span className="cognition-monitor-muted">{formatTime(item.startedAt)} · {item.cycleReason}</span>
                {item.detail?.reason ? <span className="cognition-monitor-muted">Reason: {item.detail.reason}</span> : null}
                {item.detail?.error ? <span className="cognition-monitor-error">{item.detail.error}</span> : null}
              </div>
            </article>
          ))}
        </div>
      </section>
    </>
  );
}
