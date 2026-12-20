import { NextResponse } from "next/server";

/** Answers a write error on a read-only mount with a message that says what to fix; anything else is thrown. */
export function contentWriteError(err: unknown) {
  const code = (err as NodeJS.ErrnoException).code;
  if (code === "EROFS" || code === "EACCES" || code === "EPERM") {
    return NextResponse.json({ error: "src/content is not writable. If you run in Docker, mount it without :ro." }, { status: 500 });
  }
  throw err;
}
