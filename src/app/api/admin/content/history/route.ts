import fs from "fs";
import path from "path";
import { NextResponse } from "next/server";
import { readJson, withAdmin } from "@/lib/admin/auth";
import { contentWriteError } from "@/lib/admin/content-error";
import { audit } from "@/lib/admin/store";
import { resolveContentFile } from "@/lib/content";
import { MAX_CONTENT_VERSIONS, deletedText, forgetHistory, listDeleted, listVersions, versionText } from "@/lib/content-history";

export const dynamic = "force-dynamic";

/**
 * `?file=<path on disk>`: that file's earlier versions; with `&version=<id>` the text of one.
 * Without `file`: the deleted files that can be brought back. An existing file is put back by
 * saving an old text (PUT ../content), which keeps the one it replaces.
 */
export const GET = withAdmin(async (request) => {
  const params = new URL(request.url).searchParams;
  const file = params.get("file");
  if (file === null) return NextResponse.json({ deleted: listDeleted() });
  if (!resolveContentFile(file)) return NextResponse.json({ error: "Not a markdown file name." }, { status: 400 });
  const version = params.get("version");
  if (version === null) return NextResponse.json({ versions: listVersions(file), max: MAX_CONTENT_VERSIONS });
  const content = versionText(file, Number(version));
  if (content === null) return NextResponse.json({ error: "That version is no longer kept." }, { status: 404 });
  return NextResponse.json({ content });
});

/** `{ files }` of a request, or null when it isn't a list of content paths. */
async function filesOf(request: Request): Promise<string[] | null> {
  const body = await readJson<{ files?: unknown }>(request);
  const files = body?.files;
  if (!Array.isArray(files) || !files.length || !files.every((f) => typeof f === "string" && resolveContentFile(f))) return null;
  return [...new Set(files as string[])];
}

/** Brings deleted files back where they were, with their last text: all of `{ files }` or none. */
export const POST = withAdmin(async (request) => {
  const files = await filesOf(request);
  if (!files) return NextResponse.json({ error: "Choose files to restore." }, { status: 400 });
  const texts = new Map<string, string>();
  for (const file of files) {
    if (fs.existsSync(resolveContentFile(file)!)) return NextResponse.json({ error: `${file} exists again, so it wasn't replaced. Rename that file first, or restore from its history.` }, { status: 409 });
    const text = deletedText(file);
    if (text === null) return NextResponse.json({ error: `${file} is no longer kept.` }, { status: 404 });
    texts.set(file, text);
  }
  try {
    for (const [file, text] of texts) {
      const target = resolveContentFile(file)!;
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text, { flag: "wx" }); // never over a file made meanwhile
      audit("content.restore", file);
    }
  } catch (err) {
    return contentWriteError(err);
  }
  return NextResponse.json({ ok: true });
});

/** Deletes everything kept of deleted files (`{ files }`), for good. */
export const DELETE = withAdmin(async (request) => {
  const files = await filesOf(request);
  if (!files) return NextResponse.json({ error: "Choose files to delete." }, { status: 400 });
  const kept = files.find((f) => fs.existsSync(resolveContentFile(f)!));
  if (kept) return NextResponse.json({ error: `${kept} exists again.` }, { status: 409 });
  for (const file of files) {
    forgetHistory(file);
    audit("content.forget", file);
  }
  return NextResponse.json({ ok: true });
});
