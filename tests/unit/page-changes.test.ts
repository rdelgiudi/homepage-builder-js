import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { strictParseConfig } from "@/lib/schema/parse";
import type { HomepageConfig } from "@/lib/schema/config";
import { pageChanges, pageHistory, pageState, restorePage } from "@/lib/page-changes";

type Raw = Record<string, unknown>;
function parse(raw: Raw): HomepageConfig {
  const res = strictParseConfig({ version: 2, ...raw });
  assert.ok(res.config, JSON.stringify(res.issues));
  return res.config;
}

const text = (id: string, t = "Hello") => ({ id, type: "text", content: t });
const clock = (id: string) => ({ id, type: "clock", timezone: "UTC" });

/** Home + /about; `about` = the About page's tabs. */
function site(about: Raw[], extra: Raw = {}, home: Raw[] = [{ id: "home", label: "Home", sections: [] }]): HomepageConfig {
  return parse({ tabs: home, pages: [{ id: "about", slug: "about", title: "About", tabs: about, ...extra }] });
}
const texts = (before: HomepageConfig, after: HomepageConfig, id = "about") => pageChanges(before, after, id).map((c) => c.text);

describe("pageChanges", () => {
  const base = site([{ id: "main", label: "Main", sections: [text("t1"), clock("c1")] }]);

  it("reports nothing for the same page", () => {
    assert.deepEqual(texts(base, base), []);
  });

  it("reports title, address, description and own settings", () => {
    const after = parse({
      tabs: [{ id: "home", label: "Home", sections: [] }],
      pages: [{ id: "about", slug: "info", title: "Info", description: "x", tabs: [{ id: "main", label: "Main", sections: [text("t1"), clock("c1")] }], settings: { counters: { viewers: false, visitors: true } } }],
    });
    assert.deepEqual(texts(base, after), ["Title “About” → “Info”", "Address /about → /info", "Description added", "Own counters added"]);
    assert.deepEqual(texts(after, base), ["Title “Info” → “About”", "Address /info → /about", "Description removed", "Uses the site's counters again"]);
  });

  it("reports tabs added, renamed, removed and reordered", () => {
    const a = site([
      { id: "x", label: "X", sections: [] },
      { id: "y", label: "Y", sections: [text("t1")] },
      { id: "z", label: "Z", sections: [] },
    ]);
    const b = site([
      { id: "z", label: "Zed", sections: [] },
      { id: "x", label: "X", sections: [] },
      { id: "n", label: "New", sections: [] },
    ]);
    assert.deepEqual(texts(a, b), ["Tab “Z” renamed to “Zed”", "Tab “New” added", "Tab “Y” removed with 1 widget", "Tabs reordered", "Removed Text “Hello” from “Y”"]);
  });

  it("reports widgets added, edited, removed and rearranged, with the fields that changed", () => {
    const b = site([{ id: "main", label: "Main", sections: [{ ...clock("c1"), place: "Rome" }, text("t1"), text("t2", "New")] }]);
    assert.deepEqual(texts(base, b), ["Edited Clock in “Main” (place)", "Added Text “New” to “Main”", "Widgets rearranged"]);
    const c = site([{ id: "main", label: "Main", sections: [text("t1")] }]);
    assert.deepEqual(texts(base, c), ["Removed Clock from “Main”"]);
  });

  it("matches widgets across pages: a move, not a delete and an add", () => {
    const after = site([{ id: "main", label: "Main", sections: [text("t1")] }], {}, [{ id: "home", label: "Home", sections: [clock("c1")] }]);
    assert.deepEqual(texts(base, after), ["Clock moved to Home (“Home”)"]);
    assert.deepEqual(texts(base, after, ""), ["Clock moved here from About (“Home”)"]);
  });

  it("reports unpublishing and publishing again, and restore keeps it", () => {
    const off = site([{ id: "main", label: "Main", sections: [text("t1"), clock("c1")] }], { unpublished: true });
    assert.deepEqual(texts(base, off), ["Unpublished: visitors get “page not found”"]);
    assert.deepEqual(texts(off, base), ["Published again"]);
    const r = restorePage(base, pageState(off, "about")!);
    assert.ok(r.ok && r.config.pages[0].unpublished === true);
    const back = restorePage(off, pageState(base, "about")!);
    assert.ok(back.ok && !("unpublished" in back.config.pages[0]));
  });

  it("reports a created and a deleted page", () => {
    const none = parse({ tabs: [{ id: "home", label: "Home", sections: [] }] });
    assert.deepEqual(texts(none, base), ["Page created at /about"]);
    assert.deepEqual(texts(base, none), ["Page deleted (was at /about)"]);
  });
});

describe("pageHistory", () => {
  it("dates each change by the publish that made it (revisions hold what was replaced)", () => {
    const v1 = site([{ id: "main", label: "Main", sections: [] }]);
    const v2 = site([{ id: "main", label: "Main", sections: [text("t1")] }]);
    const v3 = site([{ id: "main", label: "Main", sections: [text("t1")] }], { title: "About me" });
    const live = site([{ id: "main", label: "Main", sections: [] }], { title: "About me" });
    // Newest first: v3 was replaced at 300 (by live), v2 at 200 (by v3), v1 at 100 (by v2).
    const history = pageHistory(
      [
        { id: 3, at: 300, config: v3 },
        { id: 2, at: 200, config: v2 },
        { id: 1, at: 100, config: v1 },
      ],
      live,
      "about"
    );
    assert.deepEqual(
      history.map((h) => [h.at, h.revisionId, h.changes.map((c) => c.text)]),
      [
        [300, 3, ["Removed Text “Hello” from “Main”"]],
        [200, 2, ["Title “About” → “About me”"]],
        [100, 1, ["Added Text “Hello” to “Main”"]],
      ]
    );
  });

  it("leaves out publishes that didn't touch the page, and can't restore a page that didn't exist", () => {
    const none = parse({ tabs: [{ id: "home", label: "Home", sections: [] }] });
    const v = site([{ id: "main", label: "Main", sections: [] }]);
    const history = pageHistory(
      [
        { id: 2, at: 200, config: v },
        { id: 1, at: 100, config: none },
      ],
      v,
      "about"
    );
    assert.deepEqual(history.map((h) => [h.revisionId, h.restorable]), [[1, false]]);
  });
});

describe("restorePage", () => {
  const old = pageState(site([{ id: "main", label: "Main", sections: [text("t1"), clock("c1")] }]), "about")!;

  it("puts the old page back, giving ids used elsewhere now a new one", () => {
    // Since then the clock moved to the homepage and the page was renamed.
    const now = site([{ id: "main", label: "Main", sections: [text("t1")] }], { title: "Renamed" }, [{ id: "home", label: "Home", sections: [clock("c1")] }]);
    const r = restorePage(now, old);
    assert.ok(r.ok);
    assert.equal(r.renamed, 1);
    const page = r.config.pages.find((p) => p.id === "about")!;
    assert.equal(page.title, "About");
    assert.deepEqual(page.tabs[0].sections.map((s) => s.id), ["t1", "c1-2"]);
    assert.ok(strictParseConfig(r.config).config, "the result is a valid draft");
  });

  it("brings back a deleted page, and refuses an address another page has taken", () => {
    const deleted = parse({ tabs: [{ id: "home", label: "Home", sections: [] }] });
    const back = restorePage(deleted, old);
    assert.ok(back.ok && back.config.pages.some((p) => p.id === "about"));
    const taken = parse({ tabs: [{ id: "home", label: "Home", sections: [] }], pages: [{ id: "other", slug: "about", title: "Other", tabs: [] }] });
    const r = restorePage(taken, old);
    assert.ok(!r.ok && /Other is at \/about/.test(r.reason));
  });

  it("restores the homepage's tabs and own settings", () => {
    const before = parse({ tabs: [{ id: "home", label: "Home", sections: [text("h1")] }], homeSettings: { counters: { viewers: false, visitors: false } } });
    const now = parse({ tabs: [{ id: "home", label: "Start", sections: [] }] });
    const r = restorePage(now, pageState(before, "")!);
    assert.ok(r.ok);
    assert.equal(r.config.tabs[0].label, "Home");
    assert.deepEqual(r.config.homeSettings, before.homeSettings);
  });
});
