"use client";

import { useEffect, useState } from "react";
import { pageChanges, restorePage, type ChangeKind, type HistoryEntry, type PageChange, type PageState } from "@/lib/page-changes";
import { api, timeAgo } from "./api";
import { useAdmin } from "./store";

const ICONS: Record<ChangeKind, string> = { page: "📄", settings: "🎨", tab: "▫", widget: "🧩" };
/** Changes shown per entry before "Show all". */
const FOLD = 6;

function Changes({ changes }: { changes: PageChange[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? changes : changes.slice(0, FOLD);
  return (
    <>
      <ul className="adm-changes">
        {shown.map((c, i) => (
          <li key={i}>
            <span aria-hidden>{ICONS[c.kind]}</span> {c.text}
          </li>
        ))}
      </ul>
      {changes.length > FOLD && (
        <button type="button" className="adm-link adm-changes-more" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${changes.length} changes`}
        </button>
      )}
    </>
  );
}

/**
 * A page's edit history for the Pages screen: what the draft changes on it (not live yet), then
 * every publish that changed it, newest first, each with "Restore": the page as it was before that
 * publish goes back into the draft (one undo step; nothing is live until Publish). Worked out from
 * the stored revisions (lib/page-changes.ts), so it reaches back as far as they do.
 */
export default function PageHistory({ pageId, title }: { pageId: string; title: string }) {
  const { config, published, update } = useAdmin();
  const [history, setHistory] = useState<{ entries: HistoryEntry[]; kept: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  // Again after a publish: it adds an entry.
  useEffect(() => {
    let live = true;
    setHistory(null);
    setError(null);
    api<{ history: HistoryEntry[]; kept: number }>(`revisions?page=${encodeURIComponent(pageId)}`)
      .then((d) => live && setHistory({ entries: d.history, kept: d.kept }))
      .catch((err) => live && setError((err as Error).message));
    return () => {
      live = false;
    };
  }, [pageId, published]);

  const unpublished = pageChanges(published, config, pageId);

  const restore = async (entry: HistoryEntry) => {
    const when = new Date(entry.at).toLocaleString();
    if (!window.confirm(`Put ${title} back the way it was before the publish of ${when}? Its tabs, widgets, title, address and own settings are replaced in your draft. You can undo it, and nothing changes on the live site until you publish.`)) return;
    setNote(null);
    try {
      const { page } = await api<{ page: PageState }>(`revisions?page=${encodeURIComponent(pageId)}&revision=${entry.revisionId}`);
      const check = restorePage(config, page);
      const now = config.pages.find((p) => p.id === pageId)?.slug;
      const moved = now !== undefined && now !== page.slug ? now : null;
      if (!check.ok) return setError(check.reason);
      update((c) => {
        const r = restorePage(c, page);
        return r.ok ? r.config : c;
      });
      setError(null);
      setNote(
        `Restored into the draft as it was before ${when}.` +
          (check.renamed ? ` ${check.renamed} widget${check.renamed === 1 ? " is" : "s are"} on another page now, so the copy here got a new id.` : "") +
          (moved ? ` Its address goes back to /${page.slug}: links to /${moved} aren't changed.` : "")
      );
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <section className="adm-page-history" aria-label={`History of ${title}`}>
      <h3 className="adm-label">History</h3>
      {note && <p className="adm-notice">{note}</p>}
      {error && <p className="adm-notice is-bad">{error}</p>}
      {unpublished.length > 0 && (
        <div className="adm-history-entry is-draft">
          <div className="adm-history-head">
            <strong>Not published yet</strong>
            <span className="adm-muted">in your draft</span>
          </div>
          <Changes changes={unpublished} />
        </div>
      )}
      {!history && !error && <p className="adm-hint">Loading…</p>}
      {history && (
        <>
          {history.entries.map((e) => (
            <div key={e.revisionId} className="adm-history-entry">
              <div className="adm-history-head">
                <strong title={new Date(e.at).toLocaleString()}>Published {timeAgo(e.at)}</strong>
                {e.restorable && (
                  <button type="button" className="adm-btn is-small" onClick={() => restore(e)} title="Put this page back the way it was before this publish (into the draft)">
                    Restore before
                  </button>
                )}
              </div>
              <Changes changes={e.changes} />
            </div>
          ))}
          {!history.entries.length && <p className="adm-hint">{history.kept ? "No publish changed this page yet." : "Nothing published yet: the history starts with your first publish."}</p>}
          <p className="adm-hint">
            From the last {history.kept} publish{history.kept === 1 ? "" : "es"} of the whole site. One entry per publish, not per edit; markdown files have their own history on the Content screen.
          </p>
        </>
      )}
    </section>
  );
}
