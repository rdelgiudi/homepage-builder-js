/**
 * Earlier versions of the markdown files (server only). Like `config_revisions`, a row is the text
 * a save or a delete *replaced*; the current version is the file itself, so edits made outside the
 * panel are kept too, as soon as the panel replaces them. Rows belong to a path on disk (language
 * folder included): whatever renames a content file must call `moveHistory`.
 */
import fs from "fs";
import { adminDb } from "@/lib/admin/store";
import { resolveContentFile } from "@/lib/content";

/** Versions kept per file. */
export const MAX_CONTENT_VERSIONS = 50;

export interface ContentVersion {
  id: number;
  /** When this text was written (the file's own date). */
  writtenAt: number;
  /** When it was replaced or deleted. */
  replacedAt: number;
  /** It ended by the file being deleted, not by a newer text. */
  deleted: boolean;
  bytes: number;
}

export interface DeletedFile {
  name: string;
  deletedAt: number;
  bytes: number;
}

const onDisk = (file: string) => {
  const path = resolveContentFile(file);
  return !!path && fs.existsSync(path);
};

/**
 * Keeps a file's text as it is now: call it *before* replacing or deleting the file, so a failure
 * here stops that. Returns the new row's id, for `dropVersions` when the write then fails; null when
 * none was added: there is no such file, or the newest version already has this text (deleted and
 * restored again) and only its end is updated.
 */
export function keepVersion(file: string, deleted = false): number | null {
  const path = resolveContentFile(file);
  if (!path || !fs.existsSync(path)) return null;
  const content = fs.readFileSync(path, "utf-8");
  const writtenAt = Math.floor(fs.statSync(path).mtimeMs);
  const db = adminDb();
  const newest = db.prepare("SELECT id, content FROM content_revisions WHERE file = ? ORDER BY id DESC LIMIT 1").get(file) as { id: number; content: string } | undefined;
  if (newest?.content === content) {
    db.prepare("UPDATE content_revisions SET deleted = ?, created_at = ? WHERE id = ?").run(deleted ? 1 : 0, Date.now(), newest.id);
    return null;
  }
  const { lastInsertRowid } = db
    .prepare("INSERT INTO content_revisions (file, content, deleted, written_at, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(file, content, deleted ? 1 : 0, writtenAt, Date.now());
  db.prepare("DELETE FROM content_revisions WHERE file = ? AND id NOT IN (SELECT id FROM content_revisions WHERE file = ? ORDER BY id DESC LIMIT ?)").run(file, file, MAX_CONTENT_VERSIONS);
  return Number(lastInsertRowid);
}

export function dropVersions(ids: (number | null)[]) {
  const drop = adminDb().prepare("DELETE FROM content_revisions WHERE id = ?");
  for (const id of ids) if (id !== null) drop.run(id);
}

/** A file was renamed: its history goes with it (after what an earlier file of the new name left). */
export function moveHistory(from: string, to: string) {
  adminDb().prepare("UPDATE content_revisions SET file = ? WHERE file = ?").run(to, from);
}

/** A file's earlier versions, newest first. */
export function listVersions(file: string): ContentVersion[] {
  const rows = adminDb()
    .prepare("SELECT id, written_at, created_at, deleted, length(CAST(content AS BLOB)) AS bytes FROM content_revisions WHERE file = ? ORDER BY id DESC")
    .all(file) as { id: number; written_at: number; created_at: number; deleted: number; bytes: number }[];
  return rows.map((r) => ({ id: r.id, writtenAt: r.written_at, replacedAt: r.created_at, deleted: r.deleted === 1, bytes: r.bytes }));
}

export function versionText(file: string, id: number): string | null {
  const row = adminDb().prepare("SELECT content FROM content_revisions WHERE id = ? AND file = ?").get(id, file) as { content: string } | undefined;
  return row?.content ?? null;
}

/** Files deleted in the panel that can be brought back, latest first. */
export function listDeleted(): DeletedFile[] {
  const rows = adminDb()
    .prepare(
      `SELECT file, created_at, length(CAST(content AS BLOB)) AS bytes FROM content_revisions
       WHERE deleted = 1 AND id IN (SELECT MAX(id) FROM content_revisions GROUP BY file) ORDER BY created_at DESC, id DESC`
    )
    .all() as { file: string; created_at: number; bytes: number }[];
  return rows.filter((r) => !onDisk(r.file)).map((r) => ({ name: r.file, deletedAt: r.created_at, bytes: r.bytes }));
}

/** A deleted file's last text; null when it isn't in `listDeleted`. */
export function deletedText(file: string): string | null {
  if (onDisk(file)) return null;
  const row = adminDb().prepare("SELECT content, deleted FROM content_revisions WHERE file = ? ORDER BY id DESC LIMIT 1").get(file) as { content: string; deleted: number } | undefined;
  return row?.deleted ? row.content : null;
}

export function forgetHistory(file: string) {
  adminDb().prepare("DELETE FROM content_revisions WHERE file = ?").run(file);
}
