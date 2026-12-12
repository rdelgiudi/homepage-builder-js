import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { searchPages } from "@/components/admin/page-search";

const pages = [
  { title: "Home", slug: "" },
  { title: "About me", slug: "about" },
  { title: "Colophon", slug: "about/colophon", description: "How this site is made" },
  { title: "Café notes", slug: "notes/cafe" },
  { title: "Projects", slug: "work" },
];
const titles = (q: string) => searchPages(pages, q).map((p) => p.title);

describe("searchPages", () => {
  it("returns every page, in order, for an empty query", () => {
    assert.deepEqual(titles("  "), pages.map((p) => p.title));
  });

  it("finds by title, address and description, best first", () => {
    assert.deepEqual(titles("about"), ["About me", "Colophon"]); // title beats address
    assert.deepEqual(titles("work"), ["Projects"]);
    assert.deepEqual(titles("made"), ["Colophon"]);
  });

  it("needs every word and ignores case, accents and a leading slash", () => {
    assert.deepEqual(titles("ABOUT colophon"), ["Colophon"]);
    assert.deepEqual(titles("about nothing"), []);
    assert.deepEqual(titles("cafe"), ["Café notes"]);
    assert.deepEqual(titles("/about/col"), ["Colophon"]);
  });

  it("ranks a word start in the title above a match inside it", () => {
    assert.deepEqual(searchPages([{ title: "Workshop", slug: "a" }, { title: "Shop", slug: "b" }], "shop").map((p) => p.title), ["Shop", "Workshop"]);
  });
});
