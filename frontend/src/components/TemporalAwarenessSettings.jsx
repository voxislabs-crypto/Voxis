import { useEffect, useState } from "react";
import { useAuthFetch } from "../hooks/useAuthFetch.js";

const styles = `
  .temporal-settings {
    display: grid;
    gap: 18px;
    padding: 18px;
    border: 1px solid rgba(0, 180, 255, 0.16);
    border-radius: 10px;
    background: rgba(6, 14, 28, 0.72);
  }

  .temporal-settings-row {
    display: grid;
    grid-template-columns: minmax(160px, 1fr) minmax(120px, 180px) minmax(100px, 160px);
    align-items: center;
    gap: 12px;
    padding: 8px 0;
    border-bottom: 1px solid rgba(135, 168, 185, 0.12);
  }

  .temporal-settings-row:last-child { border-bottom: 0; }
  .temporal-settings-label { color: var(--text); font-size: 0.85rem; }
  .temporal-settings-phase { color: var(--muted); font-size: 0.75rem; text-transform: capitalize; }
  .temporal-settings input[type="time"],
  .temporal-settings input[type="text"] {
    width: 100%;
    min-width: 0;
    padding: 8px 10px;
    border: 1px solid rgba(0, 180, 255, 0.24);
    border-radius: 6px;
    background: rgba(2, 8, 18, 0.8);
    color: var(--text);
  }

  .temporal-settings-toggle { display: flex; align-items: center; gap: 8px; color: var(--text); }
  .temporal-settings-actions { display: flex; align-items: center; gap: 12px; }
  .temporal-settings-error { color: #ff9a9a; font-size: 0.8rem; }

  @media (max-width: 620px) {
    .temporal-settings-row { grid-template-columns: minmax(100px, 1fr) minmax(100px, 130px); }
    .temporal-settings-phase { grid-column: 1 / -1; }
  }
`;

function formatMinute(minute) {
  const hour = Math.floor(minute / 60);
  const remaining = minute % 60;
  return `${String(hour).padStart(2, "0")}:${String(remaining).padStart(2, "0")}`;
}

function parseMinute(value) {
  const match = /^(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

function validBoundaries(periods = []) {
  return periods.length === 8
    && periods[0]?.key === "overnight"
    && periods[0]?.startMinute === 0
    && periods.every((period, index) => Number.isInteger(period.startMinute)
      && period.startMinute >= 0
      && period.startMinute < 1440
      && (index === 0 || period.startMinute > periods[index - 1].startMinute));
}

export default function TemporalAwarenessSettings({ onStatus }) {
  const authFetch = useAuthFetch();
  const [config, setConfig] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    authFetch("/settings/temporal-awareness")
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || "Failed to load temporal settings.");
        if (active) setConfig(data);
      })
      .catch((loadError) => {
        if (active) setError(loadError.message || "Failed to load temporal settings.");
      });
    return () => { active = false; };
  }, [authFetch]);

  const updatePeriodStart = (key, value) => {
    const minute = parseMinute(value);
    if (minute == null) return;
    setConfig((current) => ({
      ...current,
      periods: current.periods.map((period) => (
        period.key === key ? { ...period, startMinute: minute } : period
      )),
    }));
  };

  const save = async () => {
    if (!config || !validBoundaries(config.periods)) {
      setError("Period starts must be in chronological order across the day.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const response = await authFetch("/settings/temporal-awareness", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(config),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Failed to save temporal settings.");
      setConfig(data);
      onStatus?.({ type: "success", message: "Temporal Awareness settings saved." });
    } catch (saveError) {
      setError(saveError.message || "Failed to save temporal settings.");
    } finally {
      setSaving(false);
    }
  };

  if (!config) {
    return <div className="temporal-settings">{error || "Loading Temporal Awareness settings…"}</div>;
  }

  const canSave = validBoundaries(config.periods) && !saving;

  return (
    <>
      <style>{styles}</style>
      <div className="temporal-settings">
        <label className="temporal-settings-toggle">
          <input
            type="checkbox"
            checked={config.enabled}
            onChange={(event) => setConfig((current) => ({ ...current, enabled: event.target.checked }))}
          />
          Enable Temporal Awareness
        </label>
        <label style={{ display: "grid", gap: 6, maxWidth: 360 }}>
          <span className="profile-label">Fallback IANA time zone</span>
          <input
            type="text"
            value={config.fallbackTimeZone}
            onChange={(event) => setConfig((current) => ({ ...current, fallbackTimeZone: event.target.value }))}
            placeholder="UTC"
          />
        </label>
        <div>
          {config.periods.map((period) => (
            <label className="temporal-settings-row" key={period.key}>
              <span className="temporal-settings-label">{period.label}</span>
              {period.key === "overnight" ? (
                <input type="time" value={formatMinute(period.startMinute)} disabled aria-label={`${period.label} begins`} />
              ) : (
                <input
                  type="time"
                  value={formatMinute(period.startMinute)}
                  onChange={(event) => updatePeriodStart(period.key, event.target.value)}
                  aria-label={`${period.label} begins`}
                />
              )}
              <span className="temporal-settings-phase">{period.dayPhase}</span>
            </label>
          ))}
        </div>
        {!validBoundaries(config.periods) && (
          <div className="temporal-settings-error">Period starts must be in chronological order; each period ends when the next begins.</div>
        )}
        {error && <div className="temporal-settings-error" role="alert">{error}</div>}
        <div className="temporal-settings-actions">
          <button type="button" className="tab active" disabled={!canSave} onClick={() => void save()}>
            {saving ? "Saving…" : "Save Temporal Settings"}
          </button>
          <span className="temporal-settings-phase">Time influences responses softly; it does not imply availability.</span>
        </div>
      </div>
    </>
  );
}