import { NextResponse } from "next/server";
import { readJson, withAdmin } from "@/lib/admin/auth";
import { audit, getRevision, listRevisions, saveDraft } from "@/lib/admin/store";
import { parseConfig } from "@/lib/schema/parse";
import { getConfig } from "@/lib/config";
import type { HomepageConfig } from "@/lib/schema/config";
import { pageHistory, pageState, type Revision } from "@/lib/page-changes";

export const dynamic = "force-dynamic";

function summarize(content: string) {
  try {
    const raw = JSON.parse(content) as { name?: unknown; tabs?: unknown; pages?: unknown };
    const pages = Array.isArray(raw.pages) ? raw.pages : [];
    // The homepage's tabs plus every page's.
    const tabs = [raw.tabs, ...pages.map((p) => (p as { tabs?: unknown })?.tabs)].flatMap((list) => (Array.isArray(list) ? list : []));
    const sections = tabs.reduce((n: number, t) => n + (Array.isArray((t as { sections?: unknown })?.sections) ? (t as { sections: unknown[] }).sections.length : 0), 0);
    return { name: typeof raw.name === "string" ? raw.name : "", pages: pages.length + 1, tabs: tabs.length, sections };
  } catch {
    return { name: "", pages: 1, tabs: 0, sections: 0 };
  }
}

/** Parsed revisions by id. A revision never changes, so each is parsed once per process. */
const parsed = new Map<number, HomepageConfig | null>();
function parsedRevisions(): Revision[] {
  return listRevisions().flatMap((r) => {
    if (!parsed.has(r.id)) {
      let config: HomepageConfig | null = null;
      try {
        // Lenient on purpose: old files lack newer fields, and both sides get the same defaults.
        config = parseConfig(JSON.parse(r.content)).config;
      } catch {}
      parsed.set(r.id, config);
    }
    const config = parsed.get(r.id);
    return config ? [{ id: r.id, at: r.created_at, config }] : [];
  });
}

/**
 * Earlier versions of homepage.json, newest first. Each was live until the next publish.
 * `?page=<id>`: that page's history instead (the publishes that changed it, lib/page-changes.ts);
 * with `&revision=<n>` also the page as it was in that version, for restoring it into the draft.
 */
export const GET = withAdmin(async (request) => {
  const url = new URL(request.url);
  const page = url.searchParams.get("page");
  if (page !== null) {
    const revisions = parsedRevisions();
    const wanted = url.searchParams.get("revision");
    if (wanted !== null) {
      const state = revisions.find((r) => r.id === Number(wanted))?.config;
      const old = state && pageState(state, page);
      if (!old) return NextResponse.json({ error: "That version of the page is no longer kept." }, { status: 404 });
      return NextResponse.json({ page: old });
    }
    return NextResponse.json({ history: pageHistory(revisions, getConfig(), page), kept: revisions.length });
  }
  return NextResponse.json({
    revisions: listRevisions().map((r) => ({ id: r.id, createdAt: r.created_at, note: r.note, bytes: r.content.length, ...summarize(r.content) })),
  });
});

/** Loads a revision into the draft. Nothing goes live until it is published. */
export const POST = withAdmin(async (request) => {
  const body = await readJson<{ id?: unknown }>(request);
  const revision = typeof body?.id === "number" ? getRevision(body.id) : undefined;
  if (!revision) return NextResponse.json({ error: "That version no longer exists." }, { status: 404 });

  let config = null;
  try {
    config = parseConfig(JSON.parse(revision.content)).config;
  } catch {}
  if (!config) return NextResponse.json({ error: "That version can't be read as a config." }, { status: 400 });

  const updatedAt = saveDraft(config);
  audit("config.restore", revision.id);
  return NextResponse.json({ ok: true, draft: config, updatedAt });
});
