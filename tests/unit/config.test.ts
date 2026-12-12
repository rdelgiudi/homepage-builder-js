import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { migrateConfig } from "@/lib/schema/migrate";
import { parseConfig, strictParseConfig } from "@/lib/schema/parse";
import { allSections, markdownLinks, siteMap } from "@/lib/pages";
import { BACKGROUND_TYPES, BANNER_CHOICES, MOBILE_NAVS, PAGE_SETTING_GROUPS, PARTICLE_EFFECTS, SITE_LAYOUTS } from "@/lib/schema/config";
import { SectionSchema, widgetMetas } from "@/widgets/meta";

type Obj = Record<string, unknown>;
const v1 = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "../fixtures/homepage.v1.json"), "utf-8")) as Obj;
const v1Tabs = v1.tabs as { label: string; sections: Obj[] }[];

describe("v1 → v2 migration", () => {
  const result = parseConfig(structuredClone(v1));
  const config = result.config!;

  it("loads the original v1 example without errors or dropped sections", () => {
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.warnings, []);
    assert.equal(config.version, 2);
    assert.deepEqual(
      config.tabs.map((t) => t.sections.length),
      v1Tabs.map((t) => t.sections.length)
    );
  });

  it("keeps every section option exactly", () => {
    v1Tabs.forEach((tab, ti) =>
      tab.sections.forEach((section, si) => {
        for (const [key, value] of Object.entries(section)) {
          assert.deepEqual((config.tabs[ti].sections[si] as Obj)[key], value, `${tab.label} → ${section.type}.${key}`);
        }
      })
    );
  });

  it("moves backgroundColor and the particle settings into background", () => {
    assert.equal(config.background.base.light, "#f3f4f6");
    assert.equal(config.background.base.dark, "#111827");
    assert.equal(config.background.effect.type, "comet");
    assert.ok(!("particleBackground" in config.effects));
    assert.ok(!("backgroundColor" in (config as Obj)));
  });

  it("turns particleBackground: false into no effect", () => {
    const off = parseConfig({ effects: { particleBackground: false, particleEffect: "comet" } }).config!;
    assert.equal(off.background.effect.type, "none");
  });

  it("gives every tab and section a unique, repeatable id", () => {
    const ids = config.tabs.flatMap((t) => [t.id, ...t.sections.map((s) => s.id)]);
    assert.equal(new Set(ids).size, ids.length);
    assert.deepEqual(config.tabs.map((t) => t.id), ["welcome", "social", "gaming", "projects", "widgets", "guestbook"]);
    assert.deepEqual(config.tabs[0].sections.slice(0, 3).map((s) => s.id), ["welcome-header", "welcome-text", "welcome-text-2"]);
    const again = parseConfig(structuredClone(v1)).config!;
    assert.deepEqual(again.tabs.flatMap((t) => t.sections.map((s) => s.id)), config.tabs.flatMap((t) => t.sections.map((s) => s.id)));
  });

  it("never gives a generated id that collides with one written by hand", () => {
    const migrated = migrateConfig({
      tabs: [
        { label: "A", sections: [{ type: "text", content: "x" }] },
        { id: "a", label: "B", sections: [{ id: "a-text", type: "text", content: "y" }] },
      ],
    });
    const tabs = migrated.tabs as { id: string; sections: { id: string }[] }[];
    assert.deepEqual(tabs.map((t) => t.id), ["a-2", "a"]);
    assert.equal(tabs[0].sections[0].id, "a-2-text");
    assert.equal(tabs[1].sections[0].id, "a-text");
  });

  it("de-duplicates tabs with the same label", () => {
    const config = parseConfig({ tabs: [{ label: "Same", sections: [] }, { label: "Same", sections: [] }] }).config!;
    assert.deepEqual(config.tabs.map((t) => t.id), ["same", "same-2"]);
  });

  it("is stable: parsing a v2 result again changes nothing", () => {
    assert.deepEqual(parseConfig(structuredClone(config)).config, config);
  });
});

describe("lenient parsing (what the public site uses)", () => {
  it("fills every default from an empty file", () => {
    const { config, errors } = parseConfig({});
    assert.deepEqual(errors, []);
    assert.equal(config!.name, "Homepage");
    assert.equal(config!.layout.site, "tabs");
    assert.equal(config!.background.effect.type, "stars");
    assert.equal(config!.effects.gradientBorders, true);
    assert.deepEqual(config!.tabs, []);
  });

  it("drops a broken section or tab, keeps the rest, and says why", () => {
    const { config, warnings } = parseConfig({
      tabs: [
        { label: "A", sections: [{ type: "header" }, { type: "no-such-widget" }, { type: "text", content: "kept" }] },
        { sections: [] },
        "not a tab",
      ],
    });
    assert.equal(config!.tabs.length, 1);
    assert.deepEqual(config!.tabs[0].sections.map((s) => s.type), ["text"]);
    assert.equal(warnings.length, 4);
    assert.match(warnings[0], /sections\[0\].*header.*title/);
    assert.match(warnings[1], /no-such-widget/);
  });

  it("refuses a config whose top level is wrong", () => {
    assert.equal(parseConfig({ name: 5 }).config, null);
    assert.match(parseConfig({ version: 3 }).errors[0], /version/);
  });
});

describe("strict parsing (what the admin panel saves)", () => {
  const valid = parseConfig(structuredClone(v1)).config!;

  it("accepts a valid config", () => {
    assert.ok(strictParseConfig(structuredClone(valid)).config);
  });

  it("reports a broken section instead of dropping it", () => {
    const broken = structuredClone(valid) as unknown as { tabs: { sections: Obj[] }[] };
    delete broken.tabs[0].sections[0].title;
    const { config, issues } = strictParseConfig(broken);
    assert.equal(config, null);
    assert.equal(issues[0].path, "tabs.0.sections.0.title");
  });

  it("rejects a missing or empty body instead of saving an empty, all-defaults site", () => {
    for (const raw of [undefined, null, "x", [], {}, { name: "Only a name" }]) {
      const { config, issues } = strictParseConfig(raw);
      assert.equal(config, null, JSON.stringify(raw));
      assert.ok(issues.length);
    }
    // An explicitly empty site is still allowed.
    assert.ok(strictParseConfig({ version: 2, tabs: [] }).config);
  });

  it("rejects duplicate ids", () => {
    const dup = structuredClone(valid);
    dup.tabs[1].sections[0].id = dup.tabs[0].sections[0].id;
    const { config, issues } = strictParseConfig(dup);
    assert.equal(config, null);
    assert.match(issues[0].message, /Duplicate id/);
  });
});

describe("widget registry", () => {
  it("lists exactly the section types the schema accepts", () => {
    const schemaTypes = SectionSchema.options.map((o) => o.shape.type.value).sort();
    assert.deepEqual(widgetMetas.map((m) => m.type).sort(), schemaTypes);
  });

  it("gives every widget defaults that are a valid section", () => {
    for (const meta of widgetMetas) {
      const result = meta.schema.safeParse({ ...meta.defaults, id: "x", type: meta.type });
      assert.ok(result.success, `${meta.type}: ${result.success ? "" : result.error.message}`);
    }
  });

  it("puts every widget in a palette category", () => {
    const categories = new Set(["content", "media", "info", "social", "gaming", "community"]);
    for (const meta of widgetMetas) assert.ok(categories.has(meta.category), `${meta.type}: ${meta.category}`);
  });
});

describe("showcase config (src/config/homepage.showcase.json)", () => {
  const showcase = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "../../src/config/homepage.showcase.json"), "utf-8"));

  it("passes the strict check the admin panel uses for publishing", () => {
    const res = strictParseConfig(showcase);
    assert.deepEqual(res.issues, []);
    assert.deepEqual(parseConfig(showcase).warnings, []);
  });

  // The homepage's widgets and every page's.
  const sections = () => allSections(strictParseConfig(showcase).config!);

  it("shows every widget type, so a new widget gets added to it", () => {
    const used = new Set<string>(sections().map((s) => s.type));
    const missing = widgetMetas.map((m) => m.type).filter((t) => !used.has(t));
    assert.deepEqual(missing, []);
  });

  it("its markdown files exist", () => {
    const files = sections().flatMap((s) => (s.type === "markdown" ? [s.file] : []));
    for (const f of files) assert.ok(fs.existsSync(path.join(import.meta.dirname, "../../src/content/en", f)), f);
  });

  it("has no key the schema doesn't know (zod would drop it silently)", () => {
    const parsed = strictParseConfig(showcase).config!;
    const lost: string[] = [];
    const walk = (raw: unknown, out: unknown, at: string) => {
      if (Array.isArray(raw)) return raw.forEach((v, i) => walk(v, (out as unknown[])?.[i], `${at}[${i}]`));
      if (!raw || typeof raw !== "object") return;
      for (const [k, v] of Object.entries(raw)) {
        if (!out || typeof out !== "object" || !(k in out)) lost.push(`${at}.${k}`);
        else walk(v, (out as Record<string, unknown>)[k], `${at}.${k}`);
      }
    };
    walk(showcase, parsed, "");
    assert.deepEqual(lost, []);
  });

  it("shows off a page's own settings: the homepage and About use the site's, the other pages cover every group", () => {
    const config = strictParseConfig(showcase).config!;
    assert.equal(config.homeSettings, undefined);
    assert.equal(config.pages.find((p) => p.slug === "about")?.settings, undefined);
    const covered = new Set(config.pages.flatMap((p) => Object.keys(p.settings ?? {})));
    assert.deepEqual([...PAGE_SETTING_GROUPS].filter((g) => !covered.has(g)), []);
  });

  it("its pages are all reachable from the homepage, and no link points at a missing page", () => {
    const config = strictParseConfig(showcase).config!;
    const fileLinks = Object.fromEntries(
      sections().flatMap((s) => (s.type === "markdown" ? [[s.file, markdownLinks(fs.readFileSync(path.join(import.meta.dirname, "../../src/content/en", s.file), "utf-8"))]] : []))
    );
    const map = siteMap(config, fileLinks);
    assert.ok(config.pages.length >= 2, "the showcase has example pages");
    assert.deepEqual(map.unreachable.map((p) => p.slug), []);
    assert.deepEqual(map.broken.map((l) => l.href), []);
    // Enough pages, nested up to the depth limit, to show the Pages screen's search, filters and tree.
    assert.ok(config.pages.length >= 20, "the showcase shows a site with many pages");
    assert.ok(config.pages.some((p) => p.slug.split("/").length === 3), "a page three levels deep");
    // One unpublished page, and nothing on a live page links to it (that would be a warning).
    assert.deepEqual(config.pages.filter((p) => p.unpublished).map((p) => p.slug), ["drafts/redesign"]);
    assert.deepEqual(map.offline, []);
    // Links inside markdown files count: About's file links the colophon (nested under About).
    assert.ok(map.links.some((l) => l.to === "about/colophon" && l.file === "showcase-pages.md"));
  });
});

/**
 * The showcase shows every feature, each on a page of its own (the Looks gallery) or a small tab (the
 * widget pages). The lists come from the schema, so a new layout, banner option, background or effect
 * fails here until a showcase page shows it (see "Keeping the showcase complete" in AGENTS.md).
 */
describe("the showcase shows every option", () => {
  const config = strictParseConfig(JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "../../src/config/homepage.showcase.json"), "utf-8"))).config!;
  const looks = [{ ...config }, ...config.pages.map((p) => p.settings ?? {})];
  const missing = (shown: unknown[], all: readonly unknown[]) => all.filter((v) => !shown.includes(v));

  it("every site layout and phone navigation", () => {
    assert.deepEqual(missing(looks.flatMap((s) => (s.layout ? [s.layout.site] : [])), SITE_LAYOUTS), []);
    assert.deepEqual(missing(looks.flatMap((s) => (s.layout ? [s.layout.mobileNav] : [])), MOBILE_NAVS), []);
  });

  it("every banner choice, and a page with its own phone banner", () => {
    const banners = looks.flatMap((s) => (s.banner ? [s.banner, ...(s.banner.phone ? [s.banner.phone] : [])] : []));
    // The language picker needs languages, which the showcase leaves out for now.
    const skip = new Set(["languagePicker"]);
    for (const [key, values] of Object.entries(BANNER_CHOICES)) {
      if (skip.has(key)) continue;
      assert.deepEqual(missing(banners.map((b) => (b as Record<string, unknown>)[key]), values), [], `banner.${key}`);
    }
    assert.ok(looks.some((s) => s.banner?.phone), "a page with its own phone banner");
  });

  it("every background type and particle effect", () => {
    const backgrounds = looks.flatMap((s) => (s.background ? [s.background] : []));
    // A video needs a file that can be relied on; uploads are not part of the repo.
    assert.deepEqual(missing(backgrounds.map((b) => b.base.type), BACKGROUND_TYPES), ["video"]);
    assert.deepEqual(missing(backgrounds.map((b) => b.effect.type), PARTICLE_EFFECTS), []);
  });

  it("the effects that are off by default are on somewhere", () => {
    const effects = looks.flatMap((s) => (s.effects ? [s.effects] : []));
    for (const key of ["mouseTrail", "widgetFrame"] as const) assert.ok(effects.some((e) => e[key]), key);
  });

  it("a tab of each arrangement, a tab with its own background, and pages with no tabs visible", () => {
    const tabs = [...config.tabs, ...config.pages.flatMap((p) => p.tabs)];
    assert.ok(tabs.some((t) => t.layout === "grid") && tabs.some((t) => t.layout === "stack"));
    assert.ok(tabs.some((t) => t.background));
    const single = config.pages.filter((p) => p.tabs.length === 1 && ["onepage", "linkinbio"].includes(p.settings?.layout?.site ?? ""));
    assert.ok(single.length >= 2, "One page and Link in bio with a single tab show no tab navigation");
  });

  it("no languages for now", () => {
    assert.deepEqual(config.languages.translations, []);
  });
});
