import { useEffect, useMemo, useState } from "react";

function pretty(value) {
  try {
    return JSON.stringify(value ?? {}, null, 2);
  } catch {
    return String(value ?? "");
  }
}

function timestamp(value) {
  if (!value) return "Not recorded";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toLocaleString();
}

function setAtPath(source, path, value) {
  const root = structuredClone(source || {});
  let cursor = root;
  for (let index = 0; index < path.length - 1; index += 1) {
    cursor[path[index]] = cursor[path[index]] && typeof cursor[path[index]] === "object"
      ? cursor[path[index]]
      : {};
    cursor = cursor[path[index]];
  }
  if (path.length) cursor[path[path.length - 1]] = value;
  return root;
}

function FieldEditor({ name, value, path, onChange, depth = 0 }) {
  const [arrayText, setArrayText] = useState(() => Array.isArray(value) ? JSON.stringify(value, null, 2) : "");
  useEffect(() => {
    if (Array.isArray(value)) setArrayText(JSON.stringify(value, null, 2));
  }, [value]);
  const label = String(name).replace(/([A-Z])/g, " $1").replace(/^./, (letter) => letter.toUpperCase());
  const inputStyle = {
    width: "100%",
    boxSizing: "border-box",
    marginTop: 4,
    padding: "7px 9px",
    borderRadius: 6,
    border: "1px solid rgba(38,255,255,0.28)",
    background: "rgba(0,0,0,0.28)",
    color: "#f5e9ff",
    font: "inherit",
    fontSize: "0.78rem",
  };

  if (value && typeof value === "object" && !Array.isArray(value)) {
    return (
      <fieldset style={{ border: "1px solid rgba(255,255,255,0.14)", borderRadius: 8, padding: 9, margin: "8px 0 0", minWidth: 0 }}>
        <legend style={{ color: "#26ffff", padding: "0 5px", fontSize: "0.78rem", fontWeight: 700 }}>{label}</legend>
        <div style={{ display: "grid", gap: 7, paddingLeft: depth ? 5 : 0 }}>
          {Object.entries(value).map(([key, child]) => (
            <FieldEditor
              key={key}
              name={key}
              value={child}
              path={[...path, key]}
              onChange={onChange}
              depth={depth + 1}
            />
          ))}
        </div>
      </fieldset>
    );
  }

  if (Array.isArray(value)) {
    const stringArray = value.every((item) => typeof item === "string");
    return (
      <label style={{ display: "block", fontSize: "0.76rem", color: "#f5e9ff" }}>
        {label}
        <textarea
          value={stringArray ? value.join("\n") : arrayText}
          rows={Math.min(8, Math.max(2, value.length || 2))}
          style={inputStyle}
          spellCheck={false}
          onChange={(event) => {
            if (stringArray) {
              onChange(path, event.target.value.split("\n").filter((line) => line.length > 0));
              return;
            }
            setArrayText(event.target.value);
            try {
              const parsed = event.target.value.trim() ? JSON.parse(event.target.value) : [];
              if (Array.isArray(parsed)) onChange(path, parsed);
            } catch {
              // Keep the user's in-progress JSON text locally; the parent draft stays valid.
            }
          }}
          aria-label={label}
        />
        <span style={{ display: "block", opacity: 0.58, fontSize: "0.66rem", marginTop: 3 }}>
          {stringArray ? "One item per line." : "JSON array. The draft updates when the JSON is valid."}
        </span>
      </label>
    );
  }

  if (typeof value === "boolean") {
    return (
      <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: "0.76rem", padding: "3px 0" }}>
        <input type="checkbox" checked={value} onChange={(event) => onChange(path, event.target.checked)} />
        {label}
      </label>
    );
  }

  if (typeof value === "number") {
    return (
      <label style={{ display: "block", fontSize: "0.76rem" }}>
        {label}
        <input type="number" value={value} style={inputStyle} onChange={(event) => {
          if (event.target.value !== "") onChange(path, Number(event.target.value));
        }} />
      </label>
    );
  }

  const longText = typeof value === "string" && (value.length > 110 || value.includes("\n"));
  return (
    <label style={{ display: "block", fontSize: "0.76rem" }}>
      {label}
      {longText ? (
        <textarea value={value ?? ""} rows={3} style={inputStyle} onChange={(event) => onChange(path, event.target.value)} />
      ) : (
        <input type="text" value={value ?? ""} style={inputStyle} onChange={(event) => onChange(path, event.target.value)} />
      )}
    </label>
  );
}

export default function PersonaV2WorkspaceReview({
  workspace,
  revisions = [],
  events = [],
  onSaveDraft,
  saving = false,
}) {
  const [showBase, setShowBase] = useState(false);
  const [showProvenance, setShowProvenance] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draftSpec, setDraftSpec] = useState(null);
  const [saveError, setSaveError] = useState("");

  useEffect(() => {
    setDraftSpec(structuredClone(workspace?.workingEnvelope?.spec || {}));
    setEditing(false);
    setSaveError("");
  }, [workspace?.id, workspace?.version]);

  const validationIssues = Array.isArray(workspace?.validationIssues)
    ? workspace.validationIssues
    : [];
  const specText = useMemo(() => pretty(workspace?.workingEnvelope?.spec), [workspace]);
  const provenanceText = useMemo(() => pretty(workspace?.workingEnvelope?.provenance), [workspace]);
  const baseText = useMemo(() => pretty(workspace?.baseEnvelope?.spec), [workspace]);

  if (!workspace) return null;

  const isCreate = workspace.operation === "CREATE_PERSONA";
  const title = draftSpec?.identity?.name || workspace.workingEnvelope?.spec?.identity?.name || "Untitled persona";
  const editable = ["draft", "needs_clarification", "validated"].includes(workspace.status);

  const updateField = (path, value) => {
    setDraftSpec((current) => setAtPath(current, path, value));
  };

  const save = async () => {
    if (!onSaveDraft || !draftSpec) return;
    setSaveError("");
    try {
      await onSaveDraft({
        spec: draftSpec,
        provenance: workspace.workingEnvelope?.provenance || {},
      });
      setEditing(false);
    } catch (error) {
      setSaveError(error?.message || "Could not save this draft.");
    }
  };

  return (
    <section
      aria-label="Persona V2 workspace review"
      style={{
        marginTop: 12,
        padding: 12,
        borderRadius: 10,
        border: "1px solid rgba(38,255,255,0.35)",
        background: "rgba(2, 8, 24, 0.55)",
        color: "#f5e9ff",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
        <div>
          <strong style={{ color: "#26ffff" }}>Workspace review · {title}</strong>
          <div style={{ fontSize: "0.72rem", opacity: 0.72, marginTop: 4 }}>
            {isCreate ? "CREATE_PERSONA" : `MODIFY_PERSONA · ID ${workspace.personaId}`}
            {" · "}Revision {workspace.version}
            {" · "}{String(workspace.status || "unknown").replaceAll("_", " ")}
          </div>
        </div>
        <div style={{ fontSize: "0.72rem", opacity: 0.72 }}>
          Updated {timestamp(workspace.updatedAt)}
        </div>
      </div>

      {validationIssues.length > 0 && (
        <div role="alert" style={{ marginTop: 10, padding: 9, borderRadius: 7, background: "rgba(255, 130, 60, 0.12)", border: "1px solid rgba(255, 160, 80, 0.4)" }}>
          <strong>Validation requires attention</strong>
          <ul style={{ margin: "6px 0 0", paddingLeft: 20 }}>
            {validationIssues.map((issue, index) => (
              <li key={`${issue.path || "issue"}-${index}`} style={{ fontSize: "0.78rem", marginTop: 3 }}>
                <code>{issue.path || "specification"}</code>: {issue.message || "Review this field."}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
        {editable && onSaveDraft && !editing && (
          <button type="button" onClick={() => { setDraftSpec(structuredClone(workspace.workingEnvelope?.spec || {})); setEditing(true); }} style={{ padding: "6px 10px", borderRadius: 7, border: "1px solid #26ffff", background: "rgba(38,255,255,0.12)", color: "#26ffff", cursor: "pointer" }}>
            Edit fields
          </button>
        )}
        {editing && (
          <>
            <button type="button" disabled={saving} onClick={() => void save()} style={{ padding: "6px 10px", borderRadius: 7, border: "1px solid #26ffff", background: "rgba(38,255,255,0.16)", color: "#26ffff", cursor: saving ? "wait" : "pointer" }}>
              {saving ? "Saving…" : "Save draft"}
            </button>
            <button type="button" disabled={saving} onClick={() => { setDraftSpec(structuredClone(workspace.workingEnvelope?.spec || {})); setEditing(false); setSaveError(""); }} style={{ padding: "6px 10px", borderRadius: 7, border: "1px solid rgba(255,255,255,0.25)", background: "transparent", color: "#f5e9ff", cursor: "pointer" }}>
              Cancel edits
            </button>
          </>
        )}
      </div>

      {saveError && <div role="alert" style={{ marginTop: 8, color: "#ffb38a", fontSize: "0.76rem" }}>{saveError}</div>}

      {editing ? (
        <div style={{ marginTop: 10 }}>
          <p style={{ fontSize: "0.72rem", opacity: 0.72, margin: "0 0 8px" }}>
            Edit authored fields in this draft. Provenance is retained. Saving does not authorize or apply the persona.
          </p>
          {Object.entries(draftSpec || {}).map(([section, values]) => (
            <FieldEditor key={section} name={section} value={values} path={[section]} onChange={updateField} />
          ))}
        </div>
      ) : (
        <details style={{ marginTop: 10 }}>
          <summary style={{ cursor: "pointer", color: "#26ffff", fontSize: "0.8rem", fontWeight: 700 }}>
            Inspect complete {isCreate ? "persona specification" : "proposed persona specification"}
          </summary>
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 420, overflow: "auto", padding: 10, borderRadius: 7, background: "rgba(0,0,0,0.32)", fontSize: "0.7rem", lineHeight: 1.45 }}>
            {specText}
          </pre>
        </details>
      )}

      {!isCreate && (
        <details open={showBase} onToggle={(event) => setShowBase(event.currentTarget.open)} style={{ marginTop: 8 }}>
          <summary style={{ cursor: "pointer", color: "#26ffff", fontSize: "0.8rem", fontWeight: 700 }}>
            Inspect original baseline snapshot
          </summary>
          <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 320, overflow: "auto", padding: 10, borderRadius: 7, background: "rgba(0,0,0,0.32)", fontSize: "0.7rem", lineHeight: 1.45 }}>
            {baseText}
          </pre>
        </details>
      )}

      <details open={showProvenance} onToggle={(event) => setShowProvenance(event.currentTarget.open)} style={{ marginTop: 8 }}>
        <summary style={{ cursor: "pointer", color: "#26ffff", fontSize: "0.8rem", fontWeight: 700 }}>
          Inspect field provenance
        </summary>
        <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 320, overflow: "auto", padding: 10, borderRadius: 7, background: "rgba(0,0,0,0.32)", fontSize: "0.7rem", lineHeight: 1.45 }}>
          {provenanceText}
        </pre>
      </details>

      <details open={showHistory} onToggle={(event) => setShowHistory(event.currentTarget.open)} style={{ marginTop: 8 }}>
        <summary style={{ cursor: "pointer", color: "#26ffff", fontSize: "0.8rem", fontWeight: 700 }}>
          Workspace history · {revisions.length} revisions · {events.length} events
        </summary>
        <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
          <div>
            <strong style={{ fontSize: "0.75rem" }}>Revisions</strong>
            {revisions.length ? revisions.map((revision) => (
              <div key={revision.id || revision.sequence} style={{ padding: "6px 8px", marginTop: 5, borderRadius: 6, background: "rgba(255,255,255,0.04)", fontSize: "0.72rem" }}>
                <strong>#{revision.sequence} · {revision.kind}</strong>
                <span style={{ opacity: 0.7 }}> · {timestamp(revision.createdAt)}</span>
                {revision.note ? <div>{revision.note}</div> : null}
              </div>
            )) : <div style={{ opacity: 0.65, fontSize: "0.72rem", marginTop: 4 }}>No revision history loaded.</div>}
          </div>
          <div>
            <strong style={{ fontSize: "0.75rem" }}>Lifecycle events</strong>
            {events.length ? events.map((item) => (
              <div key={item.id || `${item.eventType}-${item.createdAt}`} style={{ padding: "6px 8px", marginTop: 5, borderRadius: 6, background: "rgba(255,255,255,0.04)", fontSize: "0.72rem" }}>
                <strong>{item.eventType}</strong>
                <span style={{ opacity: 0.7 }}> · {timestamp(item.createdAt)}</span>
                {item.fromStatus || item.toStatus ? <div>{item.fromStatus || "—"} → {item.toStatus || "—"}</div> : null}
              </div>
            )) : <div style={{ opacity: 0.65, fontSize: "0.72rem", marginTop: 4 }}>No lifecycle events loaded.</div>}
          </div>
        </div>
      </details>
    </section>
  );
}
