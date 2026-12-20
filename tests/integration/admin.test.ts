import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { hashPassword } from "@/lib/admin/password";
import { Client, startServer, type TestServer } from "./server";

const PASSWORD = "integration test password";
const v1 = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "../fixtures/homepage.v1.json"), "utf-8"));
const content = { "about.md": "# About\n\nHello from the test." };
const ADMIN_PATHS = ["/admin", "/admin/login", "/admin/preview", "/api/admin/config"];

async function assertNoAdmin(server: TestServer) {
  for (const p of ADMIN_PATHS) {
    assert.equal((await fetch(server.url + p, { redirect: "manual" })).status, 404, p);
  }
  const login = await new Client(server.url).request("/api/admin/login", { json: { password: PASSWORD } });
  assert.equal(login.status, 404, "POST /api/admin/login");
  assert.equal((await fetch(server.url + "/")).status, 200, "the public site still works");
}

describe("admin panel switched off", () => {
  let server: TestServer;
  after(() => server?.stop());

  it("does not exist without an admin password", async () => {
    server = await startServer({ env: {}, config: v1, content });
    await assertNoAdmin(server);
  });

  it("does not exist with APP_ROLE=public, even with a password", async () => {
    await server.stop();
    server = await startServer({ env: { ADMIN_PASSWORD_HASH: await hashPassword(PASSWORD), APP_ROLE: "public" }, config: v1, content });
    await assertNoAdmin(server);
  });
});

describe("admin panel switched on", () => {
  let server: TestServer;
  let admin: Client;

  before(async () => {
    server = await startServer({ env: { ADMIN_PASSWORD_HASH: await hashPassword(PASSWORD) }, config: v1, content });
    admin = new Client(server.url);
  });
  after(() => server?.stop());

  describe("signing in", () => {
    it("refuses the API without a session", async () => {
      assert.equal((await admin.json("/api/admin/config")).status, 401);
    });

    it("refuses a wrong password", async () => {
      const res = await admin.json("/api/admin/login", { json: { password: "wrong" } });
      assert.equal(res.status, 401);
      assert.equal(res.data.error, "Wrong password.");
    });

    it("refuses a sign-in from another site, or with no origin at all", async () => {
      const evil = new Client(server.url, "https://evil.example");
      assert.equal((await evil.request("/api/admin/login", { json: { password: PASSWORD } })).status, 403);
      const none = new Client(server.url, null);
      assert.equal((await none.request("/api/admin/login", { json: { password: PASSWORD } })).status, 403);
    });

    it("signs in, with the session cookie limited to the admin paths", async () => {
      const res = await admin.request("/api/admin/login", { json: { password: PASSWORD } });
      assert.equal(res.status, 200);
      const cookies = res.headers.getSetCookie();
      assert.equal(cookies.length, 2);
      assert.deepEqual(cookies.map((c) => /Path=([^;]+)/.exec(c)?.[1]).sort(), ["/admin", "/api/admin"]);
      for (const c of cookies) {
        assert.match(c, /HttpOnly/);
        assert.match(c, /SameSite=Strict/);
        assert.doesNotMatch(c, /Secure/, "plain HTTP must still work");
      }
      assert.equal((await admin.json("/api/admin/config")).status, 200);
    });

    it("refuses a cross-site write even with a valid session", async () => {
      const res = await admin.request("/api/admin/config", { method: "DELETE", headers: { Origin: "https://evil.example" } });
      assert.equal(res.status, 403);
    });
  });

  describe("draft, preview and publish", () => {
    let published: Record<string, unknown>;

    it("serves the v1 file migrated to v2", async () => {
      const { data } = await admin.json("/api/admin/config");
      published = data.published as Record<string, unknown>;
      assert.equal(published.version, 2);
      assert.equal((published.tabs as unknown[]).length, 6);
      assert.deepEqual(data.problems, []);
      assert.equal(data.draft, null);
    });

    it("refuses to save an invalid draft and says where the problem is", async () => {
      const broken = structuredClone(published) as { tabs: { label: string }[] };
      broken.tabs[0].label = "";
      const res = await admin.json("/api/admin/config", { method: "PUT", json: { config: broken } });
      assert.equal(res.status, 400);
      assert.equal((res.data.issues as { path: string }[])[0].path, "tabs.0.label");
    });

    it("saves a draft that only the admin preview shows", async () => {
      const draft = structuredClone(published) as { name: string; tabs: { sections: unknown[] }[] };
      draft.name = "Draft Only Name";
      draft.tabs[0].sections.push({ id: "test-poll", type: "poll", question: "Pasta?", options: ["Carbonara", "Amatriciana"] });
      draft.tabs[0].sections.push({ id: "test-contact", type: "contact", askEmail: "optional" });
      draft.tabs[0].sections.push({ id: "test-suggest", type: "game-suggest", showList: true });
      draft.tabs[0].sections.push({ id: "test-history", type: "play-history", timezone: "Europe/Rome", months: 2 });
      assert.equal((await admin.json("/api/admin/config", { method: "PUT", json: { config: draft } })).status, 200);

      assert.doesNotMatch(await (await fetch(server.url + "/")).text(), /Draft Only Name/, "the live site");
      assert.match((await admin.json("/admin/preview")).text, /Draft Only Name/, "the admin preview");
      // Signed out the preview never shows the draft (streamed redirects can still answer 200).
      assert.doesNotMatch(await (await fetch(server.url + "/admin/preview")).text(), /Draft Only Name/, "the preview, signed out");
    });

    it("publishes the draft to homepage.json and keeps the old version", async () => {
      const res = await admin.json("/api/admin/config/publish", { method: "POST", json: {} });
      assert.equal(res.status, 200);
      const onDisk = JSON.parse(fs.readFileSync(server.configPath, "utf-8"));
      assert.equal(onDisk.name, "Draft Only Name");
      assert.equal(onDisk.version, 2);
      assert.match(await (await fetch(server.url + "/")).text(), /Draft Only Name/);

      const { data } = await admin.json("/api/admin/revisions");
      assert.equal((data.revisions as unknown[]).length, 1);
      assert.equal((await admin.json("/api/admin/config/publish", { method: "POST", json: {} })).status, 400, "nothing left to publish");
    });

    it("tells the homepage's history from the revisions, and serves its earlier version for restoring", async () => {
      const { data } = await admin.json("/api/admin/revisions?page=");
      const [entry] = data.history as { revisionId: number; changes: { text: string }[]; restorable: boolean }[];
      assert.equal((data.history as unknown[]).length, 1);
      assert.ok(entry.restorable);
      assert.ok(entry.changes.some((c) => c.text.startsWith("Added Poll “Pasta?”")), JSON.stringify(entry.changes));
      const old = await admin.json(`/api/admin/revisions?page=&revision=${entry.revisionId}`);
      assert.equal(old.status, 200);
      assert.ok(!JSON.stringify(old.data).includes("test-poll"), "the version before the publish");
      assert.equal((await admin.json("/api/admin/revisions?page=&revision=99999")).status, 404);
      assert.equal((await new Client(server.url).json("/api/admin/revisions?page=")).status, 401, "signed out");
    });
  });

  describe("comment moderation", () => {
    const anon = () => new Client(server.url);

    it("holds comments for approval and shows them only to their author", async () => {
      assert.equal((await admin.json("/api/admin/comments/settings", { method: "PUT", json: { mode: "pre", holdWords: [] } })).status, 200);

      const author = anon();
      const posted = await author.json("/api/comments", { json: { name: "Ann", body: "Held comment" } });
      assert.equal(posted.status, 201);
      assert.equal((posted.data.comment as { pending?: boolean }).pending, true);

      assert.doesNotMatch((await anon().json("/api/comments")).text, /Held comment/, "other visitors");
      assert.match((await author.json("/api/comments")).text, /Held comment/, "the author");
      assert.doesNotMatch((await author.json("/api/comments")).text, /visitor_hash|"status"/, "no internals leak");
    });

    it("lets the admin approve, after which everyone sees it", async () => {
      const { data } = await admin.json("/api/admin/comments?status=pending");
      const [comment] = data.comments as { id: number; body: string }[];
      assert.equal(comment.body, "Held comment");
      assert.equal((await admin.json(`/api/admin/comments/${comment.id}`, { method: "PATCH", json: { status: "approved" } })).status, 200);
      assert.match((await anon().json("/api/comments")).text, /Held comment/);
    });

    it("refuses moderation without a session", async () => {
      assert.equal((await anon().json("/api/admin/comments/1", { method: "DELETE" })).status, 401);
    });

    it("blocks a visitor from commenting again", async () => {
      const visitor = anon();
      await visitor.json("/api/comments", { json: { name: "Spam", body: "first" } });
      const { data } = await admin.json("/api/admin/comments?status=pending");
      const id = (data.comments as { id: number; body: string }[]).find((c) => c.body === "first")!.id;
      assert.equal((await admin.json(`/api/admin/comments/${id}`, { method: "PATCH", json: { blockAuthor: true } })).status, 200);
      await new Promise((r) => setTimeout(r, 5100)); // past the per-visitor posting limit
      const again = await visitor.json("/api/comments", { json: { name: "Spam", body: "second" } });
      assert.equal(again.status, 403);
    });
  });

  describe("contact form and inbox", () => {
    type Message = { id: number; name: string; email: string | null; body: string; read_at: number | null };
    const inbox = async () => (await admin.json("/api/admin/messages?filter=all")).data as { messages: Message[]; counts: { unread: number; total: number } };

    it("accepts a message only for a contact widget that is on the site", async () => {
      const visitor = new Client(server.url);
      assert.equal((await visitor.json("/api/contact", { json: { id: "no-such-form", name: "Ann", body: "Hi" } })).status, 404);
      assert.equal((await visitor.json("/api/contact", { json: { id: "test-contact", name: "", body: "Hi" } })).status, 400);
      assert.equal((await visitor.json("/api/contact", { json: { id: "test-contact", name: "Ann", email: "nope", body: "Hi" } })).status, 400);
    });

    it("stores a message privately and lets the admin mark it read", async () => {
      const visitor = new Client(server.url);
      const res = await visitor.json("/api/contact", { json: { id: "test-contact", name: "Ann", email: "ann@example.com", body: "Line one\nLine two" } });
      assert.equal(res.status, 201);
      assert.equal((await visitor.json("/api/contact", { json: { id: "test-contact", name: "Ann", body: "Again" } })).status, 429, "one message per visitor per 30s");
      assert.equal((await new Client(server.url).json("/api/admin/messages")).status, 401, "the inbox needs a session");

      const { messages, counts } = await inbox();
      const message = messages.find((m) => m.body === "Line one\nLine two")!;
      assert.ok(message, "newlines are kept");
      assert.equal(message.email, "ann@example.com");
      assert.equal(counts.unread, 1);
      assert.equal((await admin.json(`/api/admin/messages/${message.id}`, { method: "PATCH", json: { read: true } })).status, 200);
      assert.equal(((await admin.json("/api/admin/messages?counts=1")).data.counts as { unread: number }).unread, 0);
    });

    it("silently drops messages that fill the honeypot", async () => {
      const bot = new Client(server.url);
      assert.equal((await bot.json("/api/contact", { json: { id: "test-contact", name: "Bot", body: "Buy now", website: "http://spam.example" } })).status, 201);
      assert.ok(!(await inbox()).messages.some((m) => m.name === "Bot"));
    });

    it("refuses messages from a blocked visitor", async () => {
      const visitor = new Client(server.url);
      await visitor.json("/api/contact", { json: { id: "test-contact", name: "Pest", body: "first" } });
      const id = (await inbox()).messages.find((m) => m.name === "Pest")!.id;
      assert.equal((await admin.json(`/api/admin/messages/${id}`, { method: "PATCH", json: { blockAuthor: true } })).status, 200);
      assert.equal((await visitor.json("/api/contact", { json: { id: "test-contact", name: "Pest", body: "second" } })).status, 403);
      assert.equal((await admin.json(`/api/admin/messages/${id}`, { method: "DELETE" })).status, 200);
      assert.ok(!(await inbox()).messages.some((m) => m.id === id));
    });
  });

  describe("game suggestions", () => {
    it("searches and accepts suggestions only for a widget that is on the site", async () => {
      const visitor = new Client(server.url);
      assert.equal((await visitor.json("/api/game-suggestions/search?id=no-such-widget&q=hollow")).status, 404);
      assert.equal((await visitor.json("/api/game-suggestions/search?id=test-suggest&q=h")).status, 400, "too short");
      assert.equal((await visitor.json("/api/game-suggestions", { json: { id: "no-such-widget", appid: 367520 } })).status, 404);
      assert.equal((await visitor.json("/api/game-suggestions", { json: { id: "test-suggest", appid: "367520" } })).status, 400, "app id must be a number");
      assert.equal((await visitor.json("/api/game-suggestions", { json: { id: "test-suggest", appid: 0 } })).status, 400);
      assert.equal((await visitor.json("/api/game-suggestions", { json: { id: "test-suggest", appid: 1, note: "x".repeat(301) } })).status, 400, "note too long");
      // That attempt counted: a second one within 20s is refused before anything is looked up on Steam.
      assert.equal((await visitor.json("/api/game-suggestions", { json: { id: "test-suggest", appid: 2 } })).status, 429);
    });

    it("silently drops suggestions that fill the honeypot", async () => {
      const bot = new Client(server.url);
      assert.equal((await bot.json("/api/game-suggestions", { json: { id: "test-suggest", appid: 367520, website: "http://spam.example" } })).status, 201);
      const { data } = await admin.json("/api/admin/suggestions?filter=all");
      assert.deepEqual(data.games, []);
      assert.deepEqual((await bot.json("/api/game-suggestions?id=test-suggest")).data, { games: [] });
    });

    it("keeps the suggestions list behind the admin session", async () => {
      const visitor = new Client(server.url);
      assert.equal((await visitor.json("/api/admin/suggestions")).status, 401);
      assert.equal((await visitor.json("/api/admin/suggestions", { json: { appids: [1], action: "delete" } })).status, 401);
      assert.equal((await admin.json("/api/admin/suggestions", { json: { appids: [1], action: "explode" } })).status, 400);
      assert.equal((await admin.json("/api/admin/suggestions", { json: { appids: [1], action: "status", status: "nope" } })).status, 400);
      assert.deepEqual((await admin.json("/api/admin/suggestions?counts=1")).data, { counts: { unread: 0, total: 0 } });
    });
  });

  describe("gaming widgets", () => {
    it("serves an empty play history from the database", async () => {
      const res = await new Client(server.url).json("/api/widgets/play-history?id=test-history");
      assert.equal(res.status, 200);
      const data = res.data.data as { days: unknown[]; totalMinutes: number; timeZone: string };
      assert.equal(data.totalMinutes, 0);
      assert.equal(data.timeZone, "Europe/Rome");
      assert.equal(data.days.length % 7, 0);
    });

    it("only checks game servers that are in the config", async () => {
      assert.equal((await new Client(server.url).json("/api/widgets/game-server?id=no-such-widget")).status, 404);
      assert.equal((await new Client(server.url).json("/api/widgets/steam-rare?id=no-such-widget")).status, 404);
    });
  });

  describe("markdown content folders", () => {
    it("creates folders and files in them, lists both", async () => {
      assert.equal((await admin.json("/api/admin/content", { method: "PUT", json: { folder: "blog/2026" } })).status, 200);
      assert.equal((await admin.json("/api/admin/content", { method: "PUT", json: { file: "blog/2026/hello.md", content: "# Hello" } })).status, 200);
      // A file's folders are created with it.
      assert.equal((await admin.json("/api/admin/content", { method: "PUT", json: { file: "notes/todo.md", content: "x" } })).status, 200);
      const list = await admin.json("/api/admin/content");
      const data = list.data as { files: { name: string }[]; folders: string[] };
      assert.deepEqual(data.folders, ["blog", "blog/2026", "notes"]);
      assert.deepEqual(data.files.map((f) => f.name), ["about.md", "blog/2026/hello.md", "notes/todo.md"]);
      assert.equal(((await admin.json("/api/admin/content?file=blog/2026/hello.md")).data as { content: string }).content, "# Hello");
    });

    it("moves files and folders and reports every file that moved", async () => {
      let res = await admin.json("/api/admin/content", { method: "PATCH", json: { from: "notes/todo.md", to: "blog/todo.md" } });
      assert.deepEqual(res.data, { ok: true, moved: [{ from: "notes/todo.md", to: "blog/todo.md" }] });
      res = await admin.json("/api/admin/content", { method: "PATCH", json: { from: "blog", to: "archive/blog" } });
      assert.deepEqual((res.data as { moved: unknown[] }).moved, [
        { from: "blog/2026/hello.md", to: "archive/blog/2026/hello.md" },
        { from: "blog/todo.md", to: "archive/blog/todo.md" },
      ]);
      assert.match(await fetch(server.url + "/api/markdown?file=archive/blog/2026/hello.md").then((r) => r.text()), /Hello/);
    });

    it("refuses moves that clash, go into themselves or end up too deep", async () => {
      assert.equal((await admin.json("/api/admin/content", { method: "PUT", json: { file: "archive/x.md", content: "x" } })).status, 200);
      assert.equal((await admin.json("/api/admin/content", { method: "PATCH", json: { from: "archive/x.md", to: "about.md" } })).status, 409);
      assert.equal((await admin.json("/api/admin/content", { method: "PATCH", json: { from: "archive", to: "archive/inner" } })).status, 400);
      // archive/blog/2026/hello.md would end up five folders deep.
      const deep = await admin.json("/api/admin/content", { method: "PATCH", json: { from: "archive", to: "a/b/archive" } });
      assert.equal(deep.status, 400);
      assert.match(String(deep.data.error), /more than 4 folders deep/);
      assert.equal((await admin.json("/api/admin/content", { method: "PATCH", json: { from: "nope.md", to: "x.md" } })).status, 404);
    });

    it("refuses paths outside the content folder", async () => {
      for (const file of ["../evil.md", "a/../../evil.md", "/abs.md", ".git/x.md", "a//b.md"]) {
        assert.equal((await admin.json("/api/admin/content", { method: "PUT", json: { file, content: "x" } })).status, 400, file);
      }
      for (const folder of ["..", "../x", "", "a/b/c/d/e"]) {
        assert.equal((await admin.json("/api/admin/content", { method: "PUT", json: { folder } })).status, 400, folder);
      }
      assert.equal((await admin.json("/api/admin/content?folder=..", { method: "DELETE" })).status, 400);
      assert.equal((await admin.json("/api/admin/content?folder=", { method: "DELETE" })).status, 400);
    });

    it("deletes a folder with everything in it", async () => {
      assert.equal((await admin.json("/api/admin/content?folder=archive", { method: "DELETE" })).status, 200);
      const data = (await admin.json("/api/admin/content")).data as { files: { name: string }[]; folders: string[] };
      assert.deepEqual(data.files.map((f) => f.name), ["about.md"]);
      assert.deepEqual(data.folders, ["notes"]); // emptied by the move, still there
    });

    it("keeps what a save replaces, also across a move", async () => {
      const put = (file: string, content: string) => admin.json("/api/admin/content", { method: "PUT", json: { file, content } });
      const versions = async (file: string) => (await admin.json(`/api/admin/content/history?file=${file}`)).data.versions as { id: number; deleted: boolean; bytes: number }[];
      const text = async (file: string, id: number) => (await admin.json(`/api/admin/content/history?file=${file}&version=${id}`)).data.content;

      await put("log.md", "one");
      assert.deepEqual(await versions("log.md"), [], "a new file replaces nothing");
      await put("log.md", "two");
      await put("log.md", "two");
      await put("log.md", "three");
      // Edited by hand: kept as well once the panel replaces it.
      fs.writeFileSync(path.join(server.dir, "src/content/log.md"), "by hand è");
      await put("log.md", "four");
      const list = await versions("log.md");
      assert.deepEqual(await Promise.all(list.map((v) => text("log.md", v.id))), ["by hand è", "two", "one"]);
      assert.equal(list[0].bytes, 10);

      assert.equal((await admin.json("/api/admin/content", { method: "PATCH", json: { from: "log.md", to: "kept/log.md" } })).status, 200);
      assert.equal((await versions("kept/log.md")).length, 3);
      assert.deepEqual(await versions("log.md"), []);
      assert.equal((await admin.json("/api/admin/content", { method: "PATCH", json: { from: "kept", to: "moved" } })).status, 200);
      assert.equal((await versions("moved/log.md")).length, 3, "with its folder too");
      assert.equal((await admin.json(`/api/admin/content/history?file=other.md&version=${list[0].id}`)).status, 404);
    });

    it("brings deleted files back, or forgets them", async () => {
      const history = "/api/admin/content/history";
      const deleted = async () => ((await admin.json(history)).data.deleted as { name: string }[]).map((f) => f.name);
      await admin.json("/api/admin/content", { method: "PUT", json: { file: "moved/sub/b.md", content: "b" } });
      assert.equal((await admin.json("/api/admin/content?folder=moved", { method: "DELETE" })).status, 200);
      const files = ["moved/log.md", "moved/sub/b.md"];
      assert.deepEqual((await deleted()).filter((f) => f.startsWith("moved/")).sort(), files);

      // All or nothing.
      assert.equal((await admin.json(history, { method: "POST", json: { files: [...files, "never.md"] } })).status, 404);
      assert.ok(!fs.existsSync(path.join(server.dir, "src/content/moved")));
      assert.equal((await admin.json(history, { method: "POST", json: { files } })).status, 200);
      assert.equal(fs.readFileSync(path.join(server.dir, "src/content/moved/log.md"), "utf-8"), "four");
      assert.deepEqual((await deleted()).filter((f) => f.startsWith("moved/")), []);
      assert.equal((await admin.json(history, { method: "POST", json: { files } })).status, 409, "never over an existing file");
      assert.equal((await admin.json(history, { method: "DELETE", json: { files } })).status, 409);

      await admin.json("/api/admin/content?folder=moved", { method: "DELETE" });
      assert.deepEqual((await deleted()).filter((f) => f.startsWith("moved/")).sort(), files, "deleted again");
      assert.equal(((await admin.json(`${history}?file=moved/sub/b.md`)).data.versions as unknown[]).length, 1, "the same text isn't kept twice");
      assert.equal((await admin.json(history, { method: "DELETE", json: { files } })).status, 200);
      assert.deepEqual((await deleted()).filter((f) => f.startsWith("moved/")), []);
      assert.deepEqual((await admin.json(`${history}?file=moved/log.md`)).data.versions, []);
      assert.equal((await admin.json(history, { method: "POST", json: { files: ["../x.md"] } })).status, 400);
      assert.equal((await admin.json(`${history}?file=../x.md`)).status, 400);
    });

    it("needs a session", async () => {
      assert.equal((await new Client(server.url).json("/api/admin/content")).status, 401);
      assert.equal((await new Client(server.url).json("/api/admin/content/history")).status, 401);
    });
  });

  describe("public endpoints", () => {
    it("records one poll vote per visitor and lets them change it", async () => {
      const visitor = new Client(server.url);
      let res = await visitor.json("/api/poll", { json: { id: "test-poll", option: "Carbonara" } });
      assert.deepEqual(res.data, { counts: [1, 0], total: 1, voted: "Carbonara" });
      await new Promise((r) => setTimeout(r, 1100));
      res = await visitor.json("/api/poll", { json: { id: "test-poll", option: "Amatriciana" } });
      assert.deepEqual(res.data, { counts: [0, 1], total: 1, voted: "Amatriciana" });
      assert.equal((await visitor.json("/api/poll", { json: { id: "test-poll", option: "Pizza" } })).status, 400);
      assert.equal((await visitor.json("/api/poll?id=no-such-poll")).status, 404);
    });

    it("serves markdown files but nothing outside the content folder", async () => {
      assert.match((await fetch(server.url + "/api/markdown?file=about.md").then((r) => r.text())), /Hello from the test/);
      for (const bad of ["../../package.json", "..%2F..%2Fpackage.json", "/etc/passwd"]) {
        assert.equal((await fetch(`${server.url}/api/markdown?file=${bad}`)).status, 404, bad);
      }
    });

    it("refuses uploads without a session", async () => {
      const form = new FormData();
      form.append("file", new Blob(["x"], { type: "image/png" }), "x.png");
      assert.equal((await new Client(server.url).request("/api/admin/upload", { body: form })).status, 401);
    });
  });

  describe("signing out", () => {
    it("ends the session", async () => {
      assert.equal((await admin.json("/api/admin/logout", { method: "POST", json: {} })).status, 200);
      assert.equal((await admin.json("/api/admin/config")).status, 401);
    });
  });
});
