/**
 * One page's edit history, worked out by comparing two versions of the site (two publishes, or
 * the published site and the draft), and putting an old version of one page back. Pure, so it is
 * unit-tested; the server feeds it the stored revisions (config_revisions), the admin panel the
 * draft. Pages are matched by id, so a new address is a change, not a new page; widgets by id
 * across the whole site, so a widget moved to another page is a move, not a delete and an add.
 */
import type { HomepageConfig, PageSettings, Tab } from "@/lib/schema/config";
import { HOME, allIds, sitePages } from "@/lib/pages";
import { widgetMetaByType, type Section } from "@/widgets/meta";

/** A page as it was in one version: what restoring it puts back. */
export interface PageState {
  id: string;
  title: string;
  slug: string;
  description?: string;
  tabs: Tab[];
  settings?: PageSettings;
  unpublished?: boolean;
}

export type ChangeKind = "page" | "settings" | "tab" | "widget";
export interface PageChange {
  kind: ChangeKind;
  text: string;
}

export function pageState(config: HomepageConfig, id: string): PageState | undefined {
  const page = sitePages(config).find((p) => p.id === id);
  if (!page) return undefined;
  const description = id === HOME ? undefined : config.pages.find((p) => p.id === id)?.description;
  return { id, title: page.title, slug: page.slug, ...(description && { description }), tabs: page.tabs, ...(page.settings && { settings: page.settings }), ...(page.unpublished && { unpublished: true }) };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const path = (slug: string) => `/${slug}`;
const q = (s: string) => `“${s || "Untitled"}”`;
/** `titleColors` → "title colors". */
const words = (key: string) => key.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();

/** Fields that tell two widgets of one kind apart, best first: the title, else the start of the text. */
const NAME_FIELDS = ["text", "title", "question", "content", "message", "name", "file"];
const NAME_MAX = 32;

/** "Links “Find me”", "Text “Lorem ipsum dolor…”": the widget's kind, plus what tells it apart. */
export function widgetName(s: Section): string {
  const label = widgetMetaByType[s.type]?.label ?? s.type;
  const raw = s as unknown as Record<string, unknown>;
  const value = NAME_FIELDS.map((k) => raw[k]).find((v): v is string => typeof v === "string" && v.trim() !== "");
  if (!value) return label;
  const line = value.trim().replace(/\s+/g, " ");
  return `${label} ${q(line.length > NAME_MAX ? `${line.slice(0, NAME_MAX - 1).trimEnd()}…` : line)}`;
}

interface Placed {
  section: Section;
  tab: Tab;
  pageId: string;
  pageTitle: string;
}
function placeAll(config: HomepageConfig): Map<string, Placed> {
  const out = new Map<string, Placed>();
  for (const p of sitePages(config)) for (const tab of p.tabs) for (const section of tab.sections) out.set(section.id, { section, tab, pageId: p.id, pageTitle: p.title });
  return out;
}

/** What changed on page `id` from `before` to `after` (whole sites), in reading order. */
export function pageChanges(before: HomepageConfig, after: HomepageConfig, id: string): PageChange[] {
  const a = pageState(before, id);
  const b = pageState(after, id);
  if (!a && !b) return [];
  if (!a) return [{ kind: "page", text: `Page created at ${path(b!.slug)}` }];
  if (!b) return [{ kind: "page", text: `Page deleted (was at ${path(a.slug)})` }];
  const out: PageChange[] = [];
  const add = (kind: ChangeKind, text: string) => out.push({ kind, text });

  if (!a.unpublished !== !b.unpublished) add("page", b.unpublished ? "Unpublished: visitors get “page not found”" : "Published again");
  if (a.title !== b.title) add("page", `Title ${q(a.title)} → ${q(b.title)}`);
  if (a.slug !== b.slug) add("page", `Address ${path(a.slug)} → ${path(b.slug)}`);
  if ((a.description ?? "") !== (b.description ?? "")) add("page", !a.description ? "Description added" : !b.description ? "Description removed" : "Description changed");

  // Own settings: each group is all or nothing (see PageSettingsSchema).
  const sa = (a.settings ?? {}) as Record<string, unknown>;
  const sb = (b.settings ?? {}) as Record<string, unknown>;
  for (const key of [...new Set([...Object.keys(sa), ...Object.keys(sb)])]) {
    if (!(key in sa)) add("settings", `Own ${words(key)} added`);
    else if (!(key in sb)) add("settings", `Uses the site's ${words(key)} again`);
    else if (!same(sa[key], sb[key])) add("settings", `Own ${words(key)} changed`);
  }

  // Tabs, by id.
  const tabsA = new Map(a.tabs.map((t) => [t.id, t]));
  const tabsB = new Map(b.tabs.map((t) => [t.id, t]));
  for (const t of b.tabs) {
    const old = tabsA.get(t.id);
    if (!old) {
      add("tab", `Tab ${q(t.label)} added`);
      continue;
    }
    if (old.label !== t.label) add("tab", `Tab ${q(old.label)} renamed to ${q(t.label)}`);
    const { sections: _a, label: _la, ...restA } = old;
    const { sections: _b, label: _lb, ...restB } = t;
    if (!same(restA, restB)) add("tab", `Tab ${q(t.label)}: settings changed`);
  }
  for (const t of a.tabs) if (!tabsB.has(t.id)) add("tab", `Tab ${q(t.label)} removed${t.sections.length ? ` with ${t.sections.length} widget${t.sections.length === 1 ? "" : "s"}` : ""}`);
  const kept = (list: Tab[], other: Map<string, Tab>) => list.filter((t) => other.has(t.id)).map((t) => t.id);
  if (!same(kept(a.tabs, tabsB), kept(b.tabs, tabsA))) add("tab", "Tabs reordered");

  // Widgets, matched by id across the whole site.
  const allA = placeAll(before);
  const allB = placeAll(after);
  const here = (m: Map<string, Placed>) => [...m.values()].filter((x) => x.pageId === id);
  for (const x of here(allB)) {
    const old = allA.get(x.section.id);
    const name = widgetName(x.section);
    if (!old) add("widget", `Added ${name} to ${q(x.tab.label)}`);
    else if (old.pageId !== id) add("widget", `${name} moved here from ${old.pageTitle} (${q(x.tab.label)})`);
    else if (old.tab.id !== x.tab.id) add("widget", `${name} moved from ${q(old.tab.label)} to ${q(x.tab.label)}`);
    if (old && !same(old.section, x.section)) {
      const sa = old.section as Record<string, unknown>;
      const sb = x.section as Record<string, unknown>;
      const fields = [...new Set([...Object.keys(sa), ...Object.keys(sb)])].filter((k) => !same(sa[k], sb[k])).map((k) => (k === "span" ? "width" : words(k)));
      add("widget", `Edited ${name}${old.pageId !== id || old.tab.id !== x.tab.id ? "" : ` in ${q(x.tab.label)}`} (${fields.join(", ")})`);
    }
  }
  for (const x of here(allA)) {
    if (allB.get(x.section.id)?.pageId === id) continue;
    const now = allB.get(x.section.id);
    add("widget", now ? `${widgetName(x.section)} moved to ${now.pageTitle} (${q(now.tab.label)})` : `Removed ${widgetName(x.section)} from ${q(x.tab.label)}`);
  }
  // The same widgets in the same tab, in another order.
  const reordered = b.tabs.some((t) => {
    const old = tabsA.get(t.id);
    if (!old) return false;
    const inA = new Set(old.sections.map((s) => s.id));
    const inB = new Set(t.sections.map((s) => s.id));
    return !same(
      old.sections.map((s) => s.id).filter((x) => inB.has(x)),
      t.sections.map((s) => s.id).filter((x) => inA.has(x))
    );
  });
  if (reordered) add("widget", "Widgets rearranged");
  return out;
}

export type RestoreResult = { ok: true; config: HomepageConfig; renamed: number } | { ok: false; reason: string };

/**
 * Puts `old` (a page as it was) back into `site`, as one edit for the draft. A page that was
 * deleted since comes back at the end. Tab and widget ids that something else on the site uses
 * now (a widget moved to another page since) get new ids, so the draft stays valid; `renamed`
 * counts them. Refuses when another page has taken the address.
 */
export function restorePage(site: HomepageConfig, old: PageState): RestoreResult {
  if (old.id === HOME) {
    const taken = otherIds(site, HOME);
    const { tabs, renamed } = reId(old.tabs, taken);
    const { homeSettings: _drop, ...rest } = site;
    return { ok: true, config: { ...rest, tabs, ...(old.settings && { homeSettings: old.settings }) }, renamed };
  }
  const clash = site.pages.find((p) => p.slug === old.slug && p.id !== old.id);
  if (clash) return { ok: false, reason: `${clash.title} is at ${path(old.slug)} now. Change its address first.` };
  const taken = otherIds(site, old.id);
  const { tabs, renamed } = reId(old.tabs, taken);
  const current = site.pages.find((p) => p.id === old.id);
  const page = { ...(current ?? {}), id: old.id, slug: old.slug, title: old.title, description: old.description, unpublished: old.unpublished, tabs, settings: old.settings };
  if (!page.description) delete page.description;
  if (!page.unpublished) delete page.unpublished;
  if (!page.settings) delete page.settings;
  const pages = current ? site.pages.map((p) => (p.id === old.id ? page : p)) : [...site.pages, page];
  return { ok: true, config: { ...site, pages: pages as HomepageConfig["pages"] }, renamed };
}

/** Every id on the site outside page `id` (the page's own ids are about to be replaced). */
function otherIds(site: HomepageConfig, id: string): Set<string> {
  const own = new Set((sitePages(site).find((p) => p.id === id)?.tabs ?? []).flatMap((t) => [t.id, ...t.sections.map((s) => s.id)]));
  const ids = allIds(site);
  if (id !== HOME) ids.delete(id);
  for (const x of own) ids.delete(x);
  return ids;
}

function reId(tabs: Tab[], taken: Set<string>): { tabs: Tab[]; renamed: number } {
  let renamed = 0;
  const free = (id: string) => {
    if (!taken.has(id)) {
      taken.add(id);
      return id;
    }
    let n = 2;
    while (taken.has(`${id}-${n}`)) n++;
    renamed++;
    taken.add(`${id}-${n}`);
    return `${id}-${n}`;
  };
  return { tabs: tabs.map((t) => ({ ...t, id: free(t.id), sections: t.sections.map((s) => ({ ...s, id: free(s.id) })) })), renamed };
}

export interface Revision {
  id: number;
  /** When this version was replaced, i.e. when the publish that followed it happened. */
  at: number;
  config: HomepageConfig;
}

export interface HistoryEntry {
  /** The version before this publish: what "restore" puts back. */
  revisionId: number;
  /** When it was published. */
  at: number;
  changes: PageChange[];
  /** The page existed before this publish, so its earlier version can be restored. */
  restorable: boolean;
}

/**
 * The publishes that changed page `id`, newest first. A stored revision is the version a publish
 * *replaced*, dated by that publish; so the change at `revisions[i].at` is from `revisions[i]` to
 * the next newer one (`revisions[i - 1]`), or to the live file for the newest.
 */
export function pageHistory(revisions: Revision[], live: HomepageConfig, id: string): HistoryEntry[] {
  const out: HistoryEntry[] = [];
  revisions.forEach((r, i) => {
    const after = i === 0 ? live : revisions[i - 1].config;
    const changes = pageChanges(r.config, after, id);
    if (changes.length) out.push({ revisionId: r.id, at: r.at, changes, restorable: !!pageState(r.config, id) });
  });
  return out;
}
