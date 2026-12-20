"use client";

import { useEffect, useMemo, useState } from "react";
import { contentPlace, languageName, type ContentLanguages } from "@/lib/i18n/languages";
import { api, timeAgo } from "./api";
import { deletions, foldDiff, lineDiff, type DeletedFile } from "./content-diff";

interface Version {
  id: number;
  writtenAt: number;
  replacedAt: number;
  deleted: boolean;
  bytes: number;
}

const size = (bytes: number) => (bytes < 1000 ? `${bytes} B` : `${(bytes / 1000).toFixed(1)} KB`);
const exact = (ms: number) => new Date(ms).toLocaleString();

/** What putting `version` back would change in `text`. */
function Diff({ text, version }: { text: string; version: string }) {
  const lines = useMemo(() => foldDiff(lineDiff(text, version)), [text, version]);
  if (!lines.length) return <p className="adm-hint">The same as the text in the editor.</p>;
  return (
    <>
      <p className="adm-hint">Compared with the editor: restoring adds the + lines and removes the − lines.</p>
      <div className="adm-diff">
        {lines.map((l, i) =>
          l.kind === "gap" ? (
            <div key={i} className="is-gap">
              {l.count} unchanged line{l.count === 1 ? "" : "s"}
            </div>
          ) : (
            <div key={i} className={`is-${l.kind}`}>
              <span aria-label={l.kind === "same" ? undefined : l.kind}>{l.kind === "added" ? "+" : l.kind === "removed" ? "−" : " "}</span>
              <span>{l.text || " "}</span>
            </div>
          )
        )}
      </div>
    </>
  );
}

/**
 * The open file's earlier versions, beside the editor. Restoring puts a version's text into the
 * editor; it goes live when the file is saved, which keeps the text it replaces in turn.
 * `changed`: a new value after every save, to load the list again.
 */
export default function ContentHistory({ path, text, changed, onRestore }: { path: string; text: string; changed: unknown; onRestore: (content: string, when: string) => void }) {
  const [versions, setVersions] = useState<{ list: Version[]; max: number } | null>(null);
  const [open, setOpen] = useState<{ id: number; content: string | null } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api<{ versions: Version[]; max: number }>(`content/history?file=${encodeURIComponent(path)}`)
      .then((d) => {
        if (!live) return;
        setVersions({ list: d.versions, max: d.max });
        setError(null);
      })
      .catch((err) => live && setError((err as Error).message));
    return () => {
      live = false;
    };
  }, [path, changed]);

  const toggle = async (id: number) => {
    if (open?.id === id) return setOpen(null);
    setOpen({ id, content: null });
    try {
      const { content } = await api<{ content: string }>(`content/history?file=${encodeURIComponent(path)}&version=${id}`);
      // Another version may have been opened meanwhile.
      setOpen((o) => (o?.id === id ? { id, content } : o));
      setError(null);
    } catch (err) {
      setOpen((o) => (o?.id === id ? null : o));
      setError((err as Error).message);
    }
  };

  return (
    <section className="adm-content-history" aria-label="File history">
      <h3 className="adm-label">Earlier versions</h3>
      {error && <p className="adm-notice is-bad">{error}</p>}
      {!versions && !error && <p className="adm-hint">Loading…</p>}
      {versions?.list.map((v) => {
        const shown = open?.id === v.id ? open : null;
        const content = shown?.content ?? null;
        return (
          <div key={v.id} className="adm-history-entry">
            <div className="adm-history-head">
              <div>
                <strong title={exact(v.writtenAt)}>Written {timeAgo(v.writtenAt)}</strong>{" "}
                <span className="adm-muted" title={exact(v.replacedAt)}>
                  {v.deleted ? "deleted" : "replaced"} {timeAgo(v.replacedAt)}, {size(v.bytes)}
                </span>
              </div>
              <button type="button" className="adm-btn is-small" aria-expanded={!!shown} onClick={() => toggle(v.id)}>
                {shown ? "Close" : "Compare"}
              </button>
            </div>
            {shown && content === null && <p className="adm-hint">Loading…</p>}
            {content !== null && (
              <>
                <Diff text={text} version={content} />
                {content !== text && (
                  <button type="button" className="adm-btn is-small is-primary" onClick={() => onRestore(content, exact(v.writtenAt))}>
                    Restore this version
                  </button>
                )}
              </>
            )}
          </div>
        );
      })}
      {versions && (
        <p className="adm-hint">
          {versions.list.length ? "" : "No earlier versions yet. "}Every save keeps the text it replaces, up to {versions.max} versions per file. Moving or renaming a file keeps its history.
        </p>
      )}
    </section>
  );
}

/** Deleted files that can be brought back, grouped by the deletion they were part of. */
export function DeletedFiles({
  changed,
  onDisk,
  languages,
  writable,
  onRestored,
}: {
  changed: unknown;
  onDisk: string[];
  languages: ContentLanguages;
  writable: boolean;
  onRestored: (files: { name: string; code: string | null }[]) => Promise<void>;
}) {
  const [files, setFiles] = useState<DeletedFile[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api<{ deleted: DeletedFile[] }>("content/history")
      .then((d) => live && setFiles(d.deleted))
      .catch((err) => live && setError((err as Error).message));
    return () => {
      live = false;
    };
  }, [changed]);

  const names = useMemo(() => new Set([...onDisk, ...files.map((f) => f.name)]), [onDisk, files]);
  if (!files.length && !error) return null;

  const place = (file: string) => contentPlace(file, languages, names);
  const act = async (method: "POST" | "DELETE", list: string[]) => {
    const what = list.length === 1 ? place(list[0]).name : `these ${list.length} files`;
    if (method === "DELETE" && !window.confirm(`Delete ${what} for good, with every earlier version? This can't be undone.`)) return;
    setBusy(true);
    setError(null);
    try {
      await api("content/history", { method, body: { files: list } });
      setFiles((all) => all.filter((f) => !list.includes(f.name)));
      if (method === "POST") await onRestored(list.map(place));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const buttons = (list: string[], label: string) => (
    <span className="adm-inline">
      <button type="button" className="adm-btn is-small" disabled={busy || !writable} onClick={() => act("POST", list)}>
        {label}
      </button>
      <button type="button" className="adm-btn is-small is-danger" disabled={busy} onClick={() => act("DELETE", list)} title="With every earlier version. This can't be undone.">
        Delete for good
      </button>
    </span>
  );
  const row = (f: DeletedFile) => {
    const { name, code } = place(f.name);
    return (
      <span className="adm-deleted-name">
        {name}
        {code && languages.codes.length > 0 && <span className="adm-muted"> ({languageName(code, "en")})</span>}
      </span>
    );
  };

  return (
    <details className="adm-pad adm-deleted">
      <summary>Deleted files ({files.length})</summary>
      {error && <p className="adm-notice is-bad">{error}</p>}
      {deletions(files).map((group) => (
        <div key={group[0].name} className="adm-history-entry">
          <span className="adm-muted" title={exact(group[0].deletedAt)}>
            Deleted {timeAgo(group[0].deletedAt)}
          </span>
          {group.length === 1 ? (
            row(group[0])
          ) : (
            <ul>
              {group.map((f) => (
                <li key={f.name}>
                  {row(f)}
                  <button type="button" className="adm-link" disabled={busy || !writable} onClick={() => act("POST", [f.name])} aria-label={`Restore only ${f.name}`}>
                    Only this
                  </button>
                </li>
              ))}
            </ul>
          )}
          {buttons(
            group.map((f) => f.name),
            group.length === 1 ? "Restore" : `Restore all ${group.length}`
          )}
        </div>
      ))}
    </details>
  );
}
