const DRIVE_READ_CSS = `
.drive-reads {
  margin: 0 0 8px;
  padding: 6px 8px;
  border: 1px solid rgba(0, 245, 255, 0.22);
  border-radius: 8px;
  background: rgba(0, 245, 255, 0.06);
  color: #b7c7d9;
  font-size: 0.72rem;
  line-height: 1.4;
}
.drive-reads-label {
  color: #7ef0ff;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  font-size: 0.62rem;
  margin-bottom: 4px;
}
.drive-reads ul {
  margin: 0;
  padding-left: 1.1rem;
}
.drive-reads-path {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
`;

export default function DriveReadList({ reads, live = false }) {
  if (!Array.isArray(reads) || reads.length === 0) return null;
  return (
    <div className="drive-reads">
      <style>{DRIVE_READ_CSS}</style>
      <div className="drive-reads-label">{live ? "Looking at" : "Looked at"}</div>
      <ul>
        {reads.map((entry, index) => (
          <li key={`${entry?.action || "read"}-${entry?.path || index}-${index}`}>
            <span>{entry?.action || "read"}</span>
            {" "}
            <span className="drive-reads-path">{entry?.path || "(unknown path)"}</span>
            {entry?.ok === false ? " — unavailable" : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}
