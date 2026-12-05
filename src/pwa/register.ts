/**
 * Makes a published build work with no network. With the manifest and icons in index.html, that
 * is what lets a browser install the site as an app.
 *
 * Two parts. The service worker (`public/sw.js`) answers from a copy of the site when there is
 * no network. The page, here, takes that copy: it reads `offline.json` (the build's file list
 * and a hash of it, written by tools/pwa/vite-plugin.ts), fetches every file into a cache named
 * for the build, and when all of them are in, drops the copies of older builds. So a new build
 * replaces the copy the next time the app is opened with a network, and the worker never has to
 * change (sw.js says why that matters).
 *
 * Only in a build: under the dev server the files change as they are edited, and a copy would
 * serve stale ones. Waits for the page to finish loading, so taking the copy does not compete
 * with the first load. A browser that refuses the worker (no secure context, a private window,
 * service workers switched off) gets no copy either: nothing would answer from it.
 */

/** the copy's caches are named for the site's folder too: one address can hold several sites */
const cacheName = (base: URL, version: string) => `chimera:${base.pathname}:${version}`;
/** written last into a copy: one without it was cut short and is taken again */
const COMPLETE = "copy-complete";

async function takeCopy(base: URL): Promise<void> {
  if (!navigator.onLine) return; // opened from the copy: there is no newer one to ask about
  const answer = await fetch(new URL("offline.json", base), { cache: "no-cache" });
  if (!answer.ok) return;
  const { version, files } = (await answer.json()) as { version: string; files: string[] };
  const name = cacheName(base, version);
  const cache = await caches.open(name);
  const complete = new URL(COMPLETE, base).href;
  if (!(await cache.match(complete))) {
    // "no-cache": each file is checked with the server (a short answer when the browser already
    // has it), never taken on trust from the browser's own cache of an older build. All or
    // nothing: if one fails, none is added, and the older copy stays whole.
    await cache.addAll(files.map((f) => new Request(new URL(f, base), { cache: "no-cache" })));
    await cache.put(complete, new Response(version));
  }
  const ours = cacheName(base, "");
  for (const other of await caches.keys()) if (other.startsWith(ours) && other !== name) await caches.delete(other);
}

export function keepOfflineCopy(): void {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator) || !("caches" in window)) return;
  const base = new URL(import.meta.env.BASE_URL, location.href);
  const start = () =>
    void navigator.serviceWorker
      .register(new URL("sw.js", base), { scope: base.pathname })
      .then(() => takeCopy(base))
      .catch(() => {});
  if (document.readyState === "complete") start();
  else addEventListener("load", start, { once: true });
}
