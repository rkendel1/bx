import type { PageSnapshot } from "./types.js";

export const TITLE_PARTS = /\s[|·–—-]\s/;

/**
 * The page as structure alone. The page of one record is named after the record ("Acme Tools"), which is the person's data:
 * on such a page those names are left out, wherever they came from.
 */
export function structural(page: PageSnapshot): PageSnapshot {
  if (!page.path.includes("{")) return page;
  const app = page.title.split(TITLE_PARTS).slice(1).at(-1) ?? "", drop = (t: string) => (t === page.heading || t === page.title ? "" : t);
  return { ...page, title: app, heading: "", forms: page.forms.map((f) => ({ ...f, title: drop(f.title) })), tables: page.tables.map((t) => ({ ...t, title: drop(t.title) })) };
}
