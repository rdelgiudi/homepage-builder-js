/**
 * Finding pages by name or address: the Pages screen's search and the builder's page picker.
 * Pure (no React), so it is unit-tested.
 */

export interface Searchable {
  title: string;
  /** The address without the leading slash; "" for the homepage. */
  slug: string;
  description?: string;
}

/** Lower case without accents, so "cafe" finds "Café". */
export const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();

/**
 * The pages matching `query`, best first: every word of the query must appear in the title, the
 * address or the description. Title starts > title contains > address > description; ties keep
 * the given order. An empty query returns the list as it is.
 */
export function searchPages<T extends Searchable>(pages: T[], query: string): T[] {
  const words = fold(query).replace(/^\//, "").split(/\s+/).filter(Boolean);
  if (!words.length) return pages;
  const scored: { page: T; score: number; i: number }[] = [];
  pages.forEach((page, i) => {
    const title = fold(page.title);
    const address = `/${page.slug}`;
    const description = fold(page.description ?? "");
    let score = 0;
    for (const w of words) {
      if (title.startsWith(w) || title.includes(` ${w}`)) score += 4;
      else if (title.includes(w)) score += 3;
      else if (address.includes(w)) score += 2;
      else if (description.includes(w)) score += 1;
      else return;
    }
    scored.push({ page, score, i });
  });
  return scored.sort((a, b) => b.score - a.score || a.i - b.i).map((s) => s.page);
}
