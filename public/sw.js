/**
 * The installed app's service worker: it answers from the copy of the site the page keeps
 * (src/pwa/register.ts), so the app opens with no network. It is served as it is written here.
 *
 * It holds no list of files and no version, on purpose: it never has to change when the site is
 * rebuilt. The page takes the copy of each new build itself; a worker that carried the build's
 * list would have to be replaced by the browser's own update of it, and in a test browser that
 * update stalled for good while this app's page was open (with any worker, an empty one too).
 *
 * - The page itself is asked of the network first, fresh (3 s), so a new build shows as soon as
 *   it is published, and comes from the copy when there is no network.
 * - Everything else under the site's folder comes from the copy, and from the network when the
 *   copy lacks it. A request that asks for a fresh answer (a reload, the page taking a new copy)
 *   goes to the network first and to the copy only if that fails.
 * - Left alone: anything that is not a GET, a request for part of a file, another site, and
 *   /api/ (the dev server's isolator, which a copy could not answer).
 */

const ROOT = new URL(self.registration.scope);

const kept = (url) => caches.match(url, { ignoreVary: true });

/** `p`, or a rejection if it takes longer than `ms` */
const within = (p, ms) =>
  new Promise((yes, no) => {
    const t = setTimeout(() => no(new Error("too slow")), ms);
    p.then(
      (v) => (clearTimeout(t), yes(v)),
      (e) => (clearTimeout(t), no(e)),
    );
  });

async function page(request) {
  let fresh = null;
  try {
    // "no-cache": checked with the server, not the browser's own cache of an older build
    fresh = await within(fetch(request.url, { cache: "no-cache", credentials: "same-origin" }), 3000);
  } catch {
    // no network, or too slow: the copy
  }
  // a redirected answer may not be given to a page load: leave such a case to the browser
  if (fresh && fresh.ok && !fresh.redirected) return fresh;
  return (await kept(ROOT.href)) ?? fetch(request);
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || request.headers.has("range")) return;
  const url = new URL(request.url);
  if (url.origin !== ROOT.origin || !url.pathname.startsWith(ROOT.pathname) || url.pathname.startsWith(`${ROOT.pathname}api/`)) return;
  const isPage = request.mode === "navigate" && (url.pathname === ROOT.pathname || url.pathname === `${ROOT.pathname}index.html`);
  const wantsFresh = request.cache === "reload" || request.cache === "no-cache" || request.cache === "no-store";
  if (isPage) event.respondWith(page(request));
  else if (wantsFresh) event.respondWith(fetch(request).catch(() => kept(url.href).then((hit) => hit ?? Response.error())));
  else event.respondWith(kept(url.href).then((hit) => hit ?? fetch(request)));
});
