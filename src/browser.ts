/**
 * The extension's side of a page: which application is open, whether the person allowed it, and messages to its page
 * script. Outside the extension (the web app) `bridge` is null and everything that needs a page is hidden.
 *
 * The browser's own site permission is the only record of consent. Nothing is read from a site without it, and nothing is
 * observed while this panel is closed.
 */
import { ALL_SITES, pageAccess, pageSites, sitePattern } from "@feltdb/feltkit/extension";
import type { Collected, PageRequest } from "../shared/protocol";

interface Tab { id?: number; url?: string; active?: boolean; windowId?: number; lastAccessed?: number; status?: string }
interface Listeners<T extends unknown[]> { addListener(l: (...a: T) => void): void; removeListener(l: (...a: T) => void): void }
interface Script { id: string; js: string[]; matches: string[]; world?: "MAIN"; runAt?: string; allFrames?: boolean; persistAcrossSessions?: boolean }
interface Chrome {
  runtime: { id: string; onMessage: Listeners<[any, { id?: string; tab?: Tab }]> };
  tabs: {
    query(q: object): Promise<Tab[]>; get(id: number): Promise<Tab>; create(o: object): Promise<Tab>; update(id: number, o: object): Promise<Tab>; remove(id: number): Promise<void>;
    sendMessage(id: number, m: unknown, o?: object): Promise<any>; onUpdated: Listeners<[number, { status?: string; url?: string }]>; onActivated: Listeners<[{ tabId: number }]>;
  };
  windows: { getCurrent(): Promise<{ id: number }> };
  scripting: { getRegisteredContentScripts(f: object): Promise<Script[]>; registerContentScripts(s: Script[]): Promise<void>; updateContentScripts(s: Script[]): Promise<void>; unregisterContentScripts(f: object): Promise<void>; executeScript(i: object): Promise<unknown> };
  permissions: { getAll(): Promise<{ origins?: string[] }>; onAdded: Listeners<[]>; onRemoved: Listeners<[]> };
  storage: { local: { get(k: string[]): Promise<Record<string, unknown>> } };
}

const chrome = (globalThis as unknown as { chrome?: Chrome }).chrome;
const inExtension = location.protocol === "chrome-extension:" && Boolean(chrome?.scripting);

export interface Site { origin: string; tab: number; allowed: boolean }

const OBSERVER = "everywhere-observer";
const isSite = (t: Tab) => /^https?:/.test(t.url ?? "");

function create(c: Chrome) {
  /** The site beside the panel. Its address is known only for allowed sites, or right after a click on the toolbar button. */
  async function current(): Promise<Site | null> {
    const own = await instanceHost(), here = (await c.windows.getCurrent()).id, all = await c.tabs.query({}), mine = (t: Tab) => t.url?.startsWith("chrome-extension:");
    const active = all.find((t) => t.active && t.windowId === here);
    // The panel may be open as a tab or window of its own; then "beside" means the page used last. A page whose address the
    // browser withholds is a site not allowed yet: never mistaken for the one before it.
    const beside = active && !mine(active) ? active : all.filter((t) => !mine(t) && !(isSite(t) && new URL(t.url!).hostname === own)).sort((x, y) => (y.lastAccessed ?? 0) - (x.lastAccessed ?? 0))[0];
    if (!beside || !isSite(beside) || new URL(beside.url!).hostname === own) return null;
    if (!beside?.id) return null;
    const origin = new URL(beside.url!).origin;
    return { origin, tab: beside.id, allowed: await allowed(origin) };
  }
  async function instanceHost(): Promise<string | null> {
    const i = (await c.storage.local.get(["feltkit.extension.instance"]))["feltkit.extension.instance"];
    return typeof i === "string" ? new URL(i).hostname : null;
  }
  async function allowed(origin: string): Promise<boolean> {
    const sites = await pageAccess.list();
    return sites.includes(sitePattern(origin)) || ALL_SITES.some((p) => sites.includes(p)) || sites.includes(`${new URL(origin).protocol}//${new URL(origin).hostname}/*`);
  }

  /** The request observer runs on exactly the allowed sites, before the page's own code. */
  async function syncObserver(): Promise<void> {
    const stored = (await c.storage.local.get(["feltkit.extension.instance"]))["feltkit.extension.instance"];
    const matches = pageSites((await c.permissions.getAll()).origins ?? [], typeof stored === "string" ? stored : null);
    const [had] = await c.scripting.getRegisteredContentScripts({ ids: [OBSERVER] });
    if (!matches.length) { if (had) await c.scripting.unregisterContentScripts({ ids: [OBSERVER] }); return; }
    const script: Script = { id: OBSERVER, js: ["observer.js"], matches, world: "MAIN", runAt: "document_start", persistAcrossSessions: true };
    if (!had) await c.scripting.registerContentScripts([script]);
    else if (JSON.stringify([...had.matches].sort()) !== JSON.stringify([...matches].sort())) await c.scripting.updateContentScripts([script]);
    else return;
    for (const t of await c.tabs.query({ url: matches })) if (t.id) await c.scripting.executeScript({ target: { tabId: t.id }, files: ["observer.js"], world: "MAIN" }).catch(() => undefined);
  }

  const ask = <T>(tab: number, message: PageRequest): Promise<T> => c.tabs.sendMessage(tab, message, { frameId: 0 });

  /** Waits until a tab has loaded and its page script answers. */
  async function ready(tab: number, timeoutMs = 25_000): Promise<Tab> {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const t = await c.tabs.get(tab);
      if (t.status === "complete" && (await ask<{ ready?: boolean } | undefined>(tab, { type: "everywhere.ping" }).catch(() => undefined))?.ready) return t;
      if (Date.now() > until) throw new Error(t.url && !(await allowed(new URL(t.url).origin)) ? `The application moved to ${new URL(t.url).origin}, which you have not allowed.` : "The page did not finish loading.");
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  return {
    current, allowed, syncObserver, ask, ready, tabs: c.tabs,
    allow: (origin: string) => pageAccess.allow([origin]),
    remove: (site: string) => pageAccess.remove([site]),
    sites: () => pageAccess.list(),
    collect: (tab: number) => ask<Collected>(tab, { type: "everywhere.collect" }),
    read: (tab: number) => ask<{ text: string; tables: unknown }>(tab, { type: "everywhere.read" }),
    /** A page that is being left hands over what it saw last. */
    onLeaving(f: (tab: number, batch: Collected["batch"]) => void): () => void {
      const g = (m: any, from: { id?: string; tab?: Tab }) => { if (from.id === c.runtime.id && from.tab?.id && m?.type === "everywhere.leaving") f(from.tab.id, m.batch); };
      c.runtime.onMessage.addListener(g);
      return () => c.runtime.onMessage.removeListener(g);
    },
    /** Something about tabs or permissions changed. */
    onChange(f: () => void): () => void {
      const g = () => f(), sources = [c.tabs.onActivated, c.tabs.onUpdated, c.permissions.onAdded, c.permissions.onRemoved] as Array<Listeners<any>>;
      for (const s of sources) s.addListener(g);
      return () => { for (const s of sources) s.removeListener(g); };
    },
  };
}

export type Bridge = ReturnType<typeof create>;
export const bridge: Bridge | null = inExtension ? create(chrome!) : null;
