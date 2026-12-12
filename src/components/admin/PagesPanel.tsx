"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { MAX_PAGE_DEPTH, PAGE_SEGMENT, PAGE_SLUG, isReservedSlug, type HomepageConfig, type Page } from "@/lib/schema/config";
import { HOME, pagePath, parentAddress, type PageLink, type SiteMap, type SitePage, type TranslationLinks } from "@/lib/pages";
import { languageName } from "@/lib/i18n/languages";
import { widgetMetaByType } from "@/widgets/meta";
import SchemaForm from "./SchemaForm";
import { formSchemas } from "./schemas";
import { searchPages } from "./page-search";
import PageHistory from "./PageHistory";

type Obj = Record<string, unknown>;

const pageName = (map: SiteMap, slug: string) => map.pages.find((p) => p.slug === slug)?.title ?? pagePath(slug);
const widgetCount = (page: SitePage) => page.tabs.reduce((n, t) => n + t.sections.length, 0);
const hasOwnLook = (page: SitePage) => !!page.settings && Object.keys(page.settings).length > 0;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "the Links widget on Home" / "about.md (Markdown widget) on Page 2". */
export function describeLink(map: SiteMap, l: PageLink): string {
  const widget = widgetMetaByType[l.sectionType]?.label ?? "a widget";
  return `${l.file ? `${l.file}${l.lang ? ` in ${languageName(l.lang, "en")}` : ""} (${widget} widget)` : `the ${widget} widget`} on ${pageName(map, l.from)}`;
}

// --- the builder's page picker ---

/**
 * A button showing the page being edited; it opens a search box over every page (title, address,
 * description). Arrow keys move, Enter opens, Escape closes. Used by the builder and the scope bar
 * of the settings screens, so switching pages stays quick however many there are.
 */
export function PagePicker({ pages, currentId, onPick, label = "Page" }: { pages: (SitePage & { description?: string })[]; currentId: string; onPick: (id: string) => void; label?: string }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const listId = useId();
  const current = pages.find((p) => p.id === currentId) ?? pages[0];
  const results = searchPages(pages, query);
  const at = Math.min(active, Math.max(0, results.length - 1));

  // A click anywhere else closes it.
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  // Keep the highlighted option in view while arrowing through a long list.
  useEffect(() => {
    list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [at, open]);

  const show = () => {
    setQuery("");
    setActive(Math.max(0, pages.findIndex((p) => p.id === currentId)));
    setOpen(true);
  };
  const pick = (id: string) => {
    setOpen(false);
    button.current?.focus();
    if (id !== currentId) onPick(id);
  };

  return (
    <div className="adm-picker" ref={box}>
      <button
        ref={button}
        type="button"
        className="adm-input adm-picker-button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`${label}: ${current.title}${current.unpublished ? " (unpublished)" : ""}. Change`}
        title={current.unpublished ? "Unpublished: visitors get “page not found” at this address" : undefined}
        onClick={() => (open ? setOpen(false) : show())}
      >
        {/* No room for the "unpublished" tag here: an icon, and the title dimmed (the tooltip says why). */}
        <span aria-hidden>{current.id === HOME ? "🏠" : current.unpublished ? "🙈" : "📄"}</span>
        <span className={`adm-picker-title${current.unpublished ? " is-offline" : ""}`}>{current.title}</span>
        <code className="adm-picker-path">{pagePath(current.slug)}</code>
        <span aria-hidden className="adm-picker-caret">
          ▾
        </span>
      </button>
      {open && (
        <div className="adm-picker-pop">
          <input
            autoFocus
            className="adm-input"
            role="combobox"
            aria-label="Find a page by name or address"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={results.length ? `${listId}-${at}` : undefined}
            placeholder={`Search ${plural(pages.length, "page")}…`}
            value={query}
            spellCheck={false}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") setActive(Math.min(at + 1, results.length - 1));
              else if (e.key === "ArrowUp") setActive(Math.max(at - 1, 0));
              else if (e.key === "Enter" && results[at]) pick(results[at].id);
              else if (e.key === "Escape") {
                setOpen(false);
                button.current?.focus();
              } else return;
              e.preventDefault();
            }}
          />
          <ul ref={list} id={listId} role="listbox" aria-label="Pages" className="adm-picker-list">
            {results.map((p, i) => (
              <li
                key={p.id || "home"}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === at}
                className={p.id === currentId ? "is-current" : undefined}
                onPointerMove={() => i !== at && setActive(i)}
                onClick={() => pick(p.id)}
              >
                <span className="adm-picker-title">{p.title}</span>
                <code className="adm-picker-path">{pagePath(p.slug)}</code>
                {p.unpublished && <span className="adm-tag is-draft">unpublished</span>}
              </li>
            ))}
            {!results.length && <li className="adm-picker-none">No page matches “{query}”.</li>}
          </ul>
        </div>
      )}
    </div>
  );
}

// --- the Pages screen ---

/** Links on published pages that lead to an unpublished one: visitors following them get "page not found". */
function OfflineLinks({ map, links, onShowLink, bare = false }: { map: SiteMap; links: PageLink[]; onShowLink: (link: PageLink) => void; bare?: boolean }) {
  return (
    <>
      {!bare && (
        <p className="adm-notice is-warn">
          <strong>Links to unpublished pages:</strong> visitors who follow them get “page not found”.
        </p>
      )}
      <ul className="adm-broken">
        {/* One entry per place: a markdown file can link the same page more than once. */}
        {[...new Map(links.map((l) => [`${l.sectionId}|${l.file ?? ""}|${l.lang ?? ""}|${l.to}`, l])).values()].map((l, i) => (
          <li key={i}>
            <button type="button" className="adm-link" onClick={() => onShowLink(l)}>
              <code>{l.href}</code> ({pageName(map, l.to)}) in {describeLink(map, l)}
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

/** One page in the list: opens it (preview + settings), with a shortcut to its tabs and widgets. */
function PageRow({ page, depth, warn, current, linkedFrom, onOpen, onEditWidgets }: { page: SitePage; depth: number; warn: boolean; current: boolean; linkedFrom: number; onOpen: (id: string) => void; onEditWidgets: (id: string) => void }) {
  const widgets = widgetCount(page);
  return (
    <li className={`adm-row is-static adm-page-row${current ? " is-selected" : ""}${warn ? " is-warn" : ""}${page.unpublished ? " is-offline" : ""}`} style={{ paddingLeft: 6 + depth * 16 }}>
      <button type="button" className="adm-row-button" aria-current={current ? "page" : undefined} onClick={() => onOpen(page.id)} title={`Show ${page.title} (${pagePath(page.slug)}) and its settings`}>
        <span className="adm-row-icon" aria-hidden>
          {page.id === HOME ? "🏠" : warn ? "⚠️" : "📄"}
        </span>
        <span className="adm-row-text">
          <span className="adm-row-title">{page.title}</span>
          <span className="adm-row-sub">
            <code>{pagePath(page.slug)}</code>
          </span>
          <span className="adm-row-sub">
            {plural(widgets, "widget")}
            {page.id !== HOME && <> · <span title="Pages that link here">{linkedFrom ? plural(linkedFrom, "link") + " in" : "no links in"}</span></>}
          </span>
          {(page.unpublished || hasOwnLook(page)) && (
            <span className="adm-page-tags">
              {page.unpublished && (
                <span className="adm-tag is-draft" title="Visitors get “page not found” at this address">
                  unpublished
                </span>
              )}
              {hasOwnLook(page) && (
                <span className="adm-tag is-page" title={`Has its own ${Object.keys(page.settings!).join(", ")} (Header & layout / Background / Effects screens)`}>
                  own look
                </span>
              )}
            </span>
          )}
        </span>
      </button>
      <button type="button" className="adm-icon-btn adm-page-gear" aria-label={`Edit the tabs and widgets of ${page.title}`} title="Edit tabs & widgets in the builder" onClick={() => onEditWidgets(page.id)}>
        ✎
      </button>
    </li>
  );
}

type PageFilter = "all" | "unreachable" | "unpublished" | "own";

interface ListProps {
  site: HomepageConfig;
  map: SiteMap;
  /** Links in markdown files are still being read: warnings wait for that (useSiteMap). */
  checking?: boolean;
  /** Problems only a translation has (useSiteMap). */
  translations?: TranslationLinks[];
  /** The page the builder and preview show, whose settings are in the inspector. */
  currentId: string;
  onOpen: (id: string) => void;
  onEditWidgets: (id: string) => void;
  onAdd: () => void;
  onLinkFromHome: (id: string) => void;
  onShowLink: (link: PageLink) => void;
}

/**
 * The Pages screen's list: every page, searchable (title, address, description), filterable
 * (can't be reached, unpublished, own look) and shown as a tree that follows the addresses (/about/colophon
 * under /about) or A–Z. Pages that can't be reached from the homepage are marked and explained
 * below with a one-click fix; links to pages that don't exist are listed after that.
 */
export function PagesList({ site, map, checking = false, translations = [], currentId, onOpen, onEditWidgets, onAdd, onLinkFromHome, onShowLink }: ListProps) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<PageFilter>("all");
  const [view, setView] = useState<"tree" | "az">("tree");

  const unreachable = new Set(map.unreachable.map((p) => p.slug));
  const descriptions = new Map(site.pages.map((p) => [p.id, p.description ?? ""]));
  // Pages that link here (each page once, itself not counted).
  const linkedFrom = (slug: string) => new Set(map.links.filter((l) => l.to === slug && l.from !== slug).map((l) => l.from)).size;
  const row = (page: SitePage, depth: number): ReactNode => (
    <PageRow
      key={page.id || "home"}
      page={page}
      depth={depth}
      warn={unreachable.has(page.slug)}
      current={page.id === currentId}
      linkedFrom={linkedFrom(page.slug)}
      onOpen={onOpen}
      onEditWidgets={onEditWidgets}
    />
  );

  // The tree follows addresses: /about/colophon sits under /about, wherever it is linked from. A
  // page whose parent address has no page sits under the nearest page above it (or the top).
  const slugs = new Set(map.pages.map((p) => p.slug));
  const holder = (slug: string) => {
    let up = parentAddress(slug);
    while (up && !slugs.has(up)) up = parentAddress(up);
    return up;
  };
  const tree = (slug: string, depth: number): [SitePage, number][] =>
    map.pages.filter((p) => p.slug !== HOME && holder(p.slug) === slug).flatMap((p) => [[p, depth] as [SitePage, number], ...tree(p.slug, depth + 1)]);
  const ordered: [SitePage, number][] =
    view === "tree" ? [[map.pages[0], 0], ...tree(HOME, 1)] : [...map.pages].sort((a, b) => (a.id === HOME ? -1 : b.id === HOME ? 1 : a.title.localeCompare(b.title))).map((p) => [p, 0]);

  const keep = (p: SitePage) => filter === "all" || (filter === "unreachable" ? unreachable.has(p.slug) : filter === "unpublished" ? !!p.unpublished : hasOwnLook(p));
  const searching = query.trim() !== "";
  // Searching or filtering gives a flat list: the tree would show pages that don't match.
  const shown: [SitePage, number][] = searching
    ? searchPages(
        ordered.map(([p]) => ({ ...p, description: descriptions.get(p.id) })),
        query
      )
        .filter(keep)
        .map((p) => [p, 0])
    : ordered.filter(([p]) => keep(p)).map(([p, d]) => [p, filter === "all" ? d : 0]);
  const ownCount = map.pages.filter(hasOwnLook).length;
  const offlineCount = map.pages.filter((p) => p.unpublished).length;

  return (
    <>
      <div className="adm-pages-tools">
        <div className="adm-panel-head">
          <h2>
            Pages <span className="adm-count">{map.pages.length}</span>
          </h2>
          <button type="button" className="adm-btn is-small" onClick={onAdd}>
            Add page
          </button>
        </div>
        <div className="adm-pages-search">
          <input
            type="search"
            className="adm-input"
            aria-label="Search pages"
            placeholder="Search name or address…"
            title="Matches the title, the address and the description"
            value={query}
            spellCheck={false}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && shown[0]) onOpen(shown[0][0].id);
            }}
          />
          <div className="adm-pages-filters">
            <select className="adm-input adm-pages-filter" aria-label="Show" value={filter} onChange={(e) => setFilter(e.target.value as PageFilter)}>
              <option value="all">All pages ({map.pages.length})</option>
              <option value="unreachable" disabled={!map.unreachable.length && filter !== "unreachable"}>
                Can&apos;t be reached ({map.unreachable.length})
              </option>
              <option value="unpublished" disabled={!offlineCount && filter !== "unpublished"}>
                Unpublished ({offlineCount})
              </option>
              <option value="own" disabled={!ownCount && filter !== "own"}>
                Own look ({ownCount})
              </option>
            </select>
            {!searching && (
              <div className="adm-seg is-small" role="group" aria-label="Order">
                <button type="button" aria-pressed={view === "tree"} onClick={() => setView("tree")} title="By address: pages under the page whose address they continue">
                  Tree
                </button>
                <button type="button" aria-pressed={view === "az"} onClick={() => setView("az")}>
                  A–Z
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
      <ul className="adm-rows adm-pages" aria-label="Pages">
        {shown.map(([p, depth]) => row(p, depth))}
        {!shown.length && <li className="adm-empty">{searching ? `No page matches “${query.trim()}”.` : "No pages here."}</li>}
      </ul>
      {checking && map.pages.length > 1 && (
        <p className="adm-hint adm-pad adm-checking" role="status">
          Checking links…
        </p>
      )}
      {map.unreachable.length > 0 && (
        <div className="adm-pad adm-pages-warn" role="status">
          <p className="adm-notice is-warn">
            <strong>
              {map.unreachable.length === 1 ? "1 page can't" : `${map.unreachable.length} pages can't`} be reached from the homepage.
            </strong>{" "}
            Visitors only get there by typing the address (being under another page doesn&apos;t link it). Link {map.unreachable.length === 1 ? "it" : "them"} from the homepage or from a page that is
            linked.
          </p>
          <ul className="adm-unreachable-list">
            {map.unreachable.map((p) => {
              const from = map.links.filter((l) => l.to === p.slug && l.from !== p.slug);
              return (
                <li key={p.id} className="adm-unreachable">
                  <button type="button" className="adm-link adm-unreachable-name" onClick={() => onOpen(p.id)}>
                    ⚠️ {p.title} <code>{pagePath(p.slug)}</code>
                  </button>
                  <p className="adm-hint">
                    {from.length ? <>Linked only from {[...new Set(from.map((l) => pageName(map, l.from)))].join(", ")}, which can&apos;t be reached either.</> : <>No page links here.</>}{" "}
                    <button type="button" className="adm-link" onClick={() => onLinkFromHome(p.id)}>
                      Link it from Home
                    </button>
                  </p>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {translations.map((t) => (
        <div key={t.code} className="adm-pad adm-pages-warn" role="status">
          <p className="adm-notice is-warn">
            <strong>Only in {languageName(t.code, "en")}:</strong>{" "}
            {!t.unreachable.length && !t.broken.length && <>links to unpublished pages.</>}
            {t.unreachable.length > 0 && (
              <>
                {t.unreachable.map((p) => p.title).join(", ")} can&apos;t be reached from the homepage. The original markdown files link there, their {languageName(t.code, "en")} versions don&apos;t.
              </>
            )}
            {t.unreachable.length > 0 && t.broken.length > 0 && " "}
            {t.broken.length > 0 && <>Links to pages that don&apos;t exist:</>}
          </p>
          {t.offline.length > 0 && <OfflineLinks map={map} links={t.offline} onShowLink={onShowLink} bare={!t.unreachable.length && !t.broken.length} />}
          {t.broken.length > 0 && (
            <ul className="adm-broken">
              {t.broken.map((l, i) => (
                <li key={i}>
                  <button type="button" className="adm-link" onClick={() => onShowLink(l)}>
                    <code>{l.href}</code> in {describeLink(map, l)}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ))}
      {map.offline.length > 0 && (
        <div className="adm-pad">
          <OfflineLinks map={map} links={map.offline} onShowLink={onShowLink} />
        </div>
      )}
      {map.broken.length > 0 && (
        <div className="adm-pad">
          <p className="adm-notice is-warn">
            <strong>Links to pages that don&apos;t exist:</strong>
          </p>
          <ul className="adm-broken">
            {map.broken.map((l, i) => (
              <li key={i}>
                <button type="button" className="adm-link" onClick={() => onShowLink(l)}>
                  <code>{l.href}</code> in {describeLink(map, l)}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

interface InspectorProps {
  site: HomepageConfig;
  map: SiteMap;
  pageId: string;
  onEdit: (fn: (page: Page) => Page) => void;
  /** Changes the address; returns the markdown files that still link to the old one. */
  onAddress: (slug: string) => string[];
  onDelete: () => void;
  onLinkFromHome: () => void;
  onShowLink: (link: PageLink) => void;
  /** Opens the page's tabs and widgets in the builder. */
  onEditWidgets: () => void;
}

/** Settings of one page: title, description, address, where it is linked from, delete. Render it with `key={pageId}`. */
export function PageInspector({ site, map, pageId, onEdit, onAddress, onDelete, onLinkFromHome, onShowLink, onEditWidgets }: InspectorProps) {
  const page = site.pages.find((p) => p.id === pageId);
  const slug = page?.slug ?? HOME;
  // The address is "under" (another page's address, "" = top level) + "/" + this page's own level.
  const [under, setUnder] = useState(parentAddress(slug));
  const [segment, setSegment] = useState(slug.slice(slug.lastIndexOf("/") + 1));
  const [error, setError] = useState<string | null>(null);
  const [leftover, setLeftover] = useState<string[]>([]);

  // One entry per place (a markdown file can link here more than once).
  const incoming = [...new Map(map.links.filter((l) => l.to === slug && l.from !== slug).map((l) => [`${l.from}|${l.sectionId}|${l.file ?? ""}`, l])).values()];
  const outgoing = map.links.filter((l) => l.from === slug && l.to !== slug);
  const reachable = map.reachable.has(slug);

  const links = (
    <>
      <h3 className="adm-label">Linked from</h3>
      {incoming.length ? (
        <ul className="adm-broken">
          {incoming.map((l, i) => (
            <li key={i}>
              <button type="button" className="adm-link" onClick={() => onShowLink(l)}>
                {describeLink(map, l)}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="adm-hint">{page ? "Nothing links here yet." : "The homepage is where visitors arrive."}</p>
      )}
      <h3 className="adm-label">Links to</h3>
      {outgoing.length ? (
        <ul className="adm-broken">
          {[...new Map(outgoing.map((l) => [l.to, l])).values()].map((l) => (
            <li key={l.to}>
              {pageName(map, l.to)} <code>{pagePath(l.to)}</code>
              {!map.pages.some((p) => p.slug === l.to) && <span className="adm-bad"> (no such page)</span>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="adm-hint">No other pages.</p>
      )}
    </>
  );

  if (!page) {
    return (
      <>
        <div className="adm-panel-head">
          <h2>🏠 Homepage</h2>
          <button type="button" className="adm-btn is-small" onClick={onEditWidgets}>
            Edit tabs &amp; widgets
          </button>
        </div>
        <div className="adm-pad">
          <p className="adm-hint">
            The homepage is at <code>/</code>. Its name, tagline, layout and look are on the Header &amp; layout, Background and Effects screens (Whole site, or One page → Home). Every other page should be reachable from here by following links: a Links widget, a link in a
            Markdown file, a button, a project card…
          </p>
          {links}
          <PageHistory pageId={HOME} title="the homepage" />
        </div>
      </>
    );
  }

  const own = segment.trim().toLowerCase();
  const next = under ? `${under}/${own}` : own;
  // Pages under this one move along when its address changes.
  const inside = (s: string) => s === page.slug || s.startsWith(`${page.slug}/`);
  const descendants = site.pages.filter((p) => p.id !== page.id && inside(p.slug));
  /** Unpublishing is a page field like any other: in the draft, live on Publish. */
  const setOffline = (off: boolean) =>
    onEdit((p) => {
      const { unpublished: _was, ...rest } = p;
      return off ? { ...rest, unpublished: true } : rest;
    });
  const inboundOffline = map.offline.filter((l) => l.to === page.slug).length;
  // It can go under any page except itself and the pages under it, while the result stays shallow enough.
  const deepest = Math.max(0, ...descendants.map((p) => p.slug.split("/").length - page.slug.split("/").length));
  const parents = site.pages.filter((p) => !inside(p.slug) && p.slug.split("/").length + 1 + deepest <= MAX_PAGE_DEPTH);
  const changeAddress = () => {
    if (next === page.slug) return setError(null);
    if (!PAGE_SEGMENT.test(own)) return setError("Use lowercase letters, numbers and dashes, starting with a letter or number.");
    if (!PAGE_SLUG.test(next) || next.split("/").length + deepest > MAX_PAGE_DEPTH) return setError(`That goes more than ${MAX_PAGE_DEPTH} levels deep.`);
    if (isReservedSlug(next)) return setError("The site uses this address itself (anything starting with admin or api, and posts, overlay, ws).");
    // Every address that changes (this page and the ones under it) must still be free.
    const others = new Set(site.pages.filter((p) => !inside(p.slug)).map((p) => p.slug));
    const clash = [page, ...descendants].map((p) => next + p.slug.slice(page.slug.length)).find((s) => others.has(s));
    if (clash) return setError(`Another page is already at /${clash}.`);
    setError(null);
    setLeftover(onAddress(next));
  };

  return (
    <>
      <div className="adm-panel-head">
        <h2>📄 {page.title}</h2>
          <button type="button" className="adm-btn is-small" onClick={onEditWidgets}>
            Edit tabs &amp; widgets
          </button>
      </div>
      <div className="adm-pad">
        {page.unpublished ? (
          <div className="adm-notice is-warn adm-offline-note">
            <strong>Unpublished.</strong> Visitors get “page not found” at <code>{pagePath(page.slug)}</code> once you publish; everything on it stays here and in the preview.
            {inboundOffline > 0 && <> {inboundOffline === 1 ? "1 link on a published page still leads" : `${inboundOffline} links on published pages still lead`} here (listed on the left).</>}
            {descendants.length > 0 && <> {descendants.map((p) => p.title).join(", ")} under it stay{descendants.length === 1 ? "s" : ""} published.</>}{" "}
            <button type="button" className="adm-link" onClick={() => setOffline(false)}>
              Publish this page again
            </button>
          </div>
        ) : !reachable && (
          <div className="adm-notice is-warn">
            Nobody can reach this page from the homepage.{" "}
            <button type="button" className="adm-link" onClick={onLinkFromHome}>
              Link it from Home
            </button>
          </div>
        )}
        <SchemaForm schema={formSchemas.page} hide={["unpublished"]} value={page as unknown as Obj} onChange={(v) => onEdit((p) => ({ ...(v as unknown as Page), id: p.id, slug: p.slug, tabs: p.tabs }))} />
        <form
          className="adm-field"
          onSubmit={(e) => {
            e.preventDefault();
            changeAddress();
          }}
        >
          <span className="adm-label">Address</span>
          <label className="adm-label adm-sub" htmlFor="adm-page-under">
            Under
          </label>
          <select id="adm-page-under" className="adm-input" value={under} onChange={(e) => setUnder(e.target.value)}>
            <option value="">Nothing: a top-level page</option>
            {under && !parents.some((p) => p.slug === under) && <option value={under}>/{under} (no page there)</option>}
            {parents.map((p) => (
              <option key={p.id} value={p.slug}>
                {p.title} ({pagePath(p.slug)})
              </option>
            ))}
          </select>
          <label className="adm-label adm-sub" htmlFor="adm-page-address">
            Its own part of the address
          </label>
          <div className="adm-inline">
            <span className="adm-muted adm-address-prefix">/{under ? `${under}/` : ""}</span>
            <input id="adm-page-address" className="adm-input" value={segment} onChange={(e) => setSegment(e.target.value)} spellCheck={false} />
            <button type="submit" className="adm-btn is-small" disabled={next === page.slug}>
              Change
            </button>
          </div>
          <span className="adm-hint">
            {next !== page.slug && own ? (
              <>
                New address: <code>{pagePath(next)}</code>.{" "}
              </>
            ) : null}
            {descendants.length > 0 && (
              <>
                {descendants.map((p) => p.title).join(", ")} {descendants.length === 1 ? "is" : "are"} under this page and move{descendants.length === 1 ? "s" : ""} along.{" "}
              </>
            )}
            Links to the old addresses in widgets are updated in the draft. The page moves when you publish.
          </span>
          {error && <span className="adm-bad">{error}</span>}
          {leftover.length > 0 && (
            <span className="adm-notice is-warn">
              Markdown files are live as you save them, so they weren&apos;t changed. After publishing, update the link in {leftover.join(", ")} on the Content screen.
            </span>
          )}
        </form>
        {links}
        <div className="adm-actions">
          <button
            type="button"
            className="adm-btn"
            onClick={() => setOffline(!page.unpublished)}
            title={page.unpublished ? "Visitors can open it again after you publish" : "Visitors get “page not found” after you publish; the page and its widgets stay here"}
          >
            {page.unpublished ? "Publish page again" : "Unpublish page"}
          </button>
          <button type="button" className="adm-btn is-danger" onClick={onDelete}>
            Delete page
          </button>
        </div>
        <PageHistory pageId={page.id} title={page.title} />
      </div>
    </>
  );
}
