/**
 * The installed app with no network, for real: serves a build, lets the page take its copy,
 * STOPS THE SERVER, and opens the app again. Then the same for a new build: the server comes
 * back with a changed page and file list, the app is opened once with it, the server stops, and
 * the app must open as the new build.
 *
 *   bun run build && bun tools/offline-check.ts [--base /x/] [--port 5319]
 *   (CHIMERA_CHROME=<a Chromium> when Playwright's own is not installed; --base as the build's)
 *
 * It stops its own server because a browser's "offline" switch is not enough: under Playwright
 * it turns the page's requests off but not the service worker's, so a page that only seemed to
 * come from the copy passed. The browser's profile is kept across the visits, as a device's is.
 */
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const base = arg("base") ?? "/";
const port = Number(arg("port") ?? 5319);
const dist = new URL("../dist/", import.meta.url).pathname;
const url = `http://127.0.0.1:${port}${base}`;
const NEW = "b".repeat(16);

if (!existsSync(join(dist, "offline.json"))) {
  console.error("no build with an offline list in dist/: run `bun run build` first");
  process.exit(1);
}

/** the build as it is, or (`changed`) as a newer one: another page, another hash of the files */
function serve(changed: boolean) {
  return Bun.serve({
    hostname: "127.0.0.1",
    port,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (!path.startsWith(base)) return new Response("not found", { status: 404 });
      let rel = path.slice(base.length);
      if (rel === "" || rel.endsWith("/")) rel += "index.html";
      const file = Bun.file(join(dist, rel));
      if (!(await file.exists())) return new Response("not found", { status: 404 });
      if (changed && rel === "index.html") return new Response((await file.text()).replace("<title>", '<meta name="newer-build" content="1" /><title>'), { headers: { "content-type": "text/html" } });
      if (changed && rel === "offline.json") return Response.json({ ...(await file.json()), version: NEW });
      return new Response(file);
    },
  });
}

const failures: string[] = [];
const fail = (m: string) => {
  failures.push(m);
  console.log(`  FAIL ${m}`);
};

const profile = mkdtempSync(join(tmpdir(), "chimera-offline-"));
/** one visit, in a browser started for it on the kept profile (a device between two days) */
async function visit<T>(what: (page: Page, context: BrowserContext) => Promise<T>): Promise<T> {
  const context = await chromium.launchPersistentContext(profile, {
    headless: true,
    executablePath: process.env.CHIMERA_CHROME || undefined,
    args: ["--autoplay-policy=no-user-gesture-required"],
    viewport: { width: 1280, height: 900 },
  });
  try {
    return await what(context.pages()[0] ?? (await context.newPage()), context);
  } finally {
    await context.close();
  }
}

type Copy = { version: string; entries: number; complete: boolean; newerPage: boolean };
const copies = (page: Page) =>
  page.evaluate(async () => {
    const out: { version: string; entries: number; complete: boolean; newerPage: boolean }[] = [];
    for (const name of (await caches.keys()).filter((n) => n.startsWith("chimera:"))) {
      const cache = await caches.open(name);
      const keys = await cache.keys();
      const kept = await cache.match(new URL("./", location.href).href);
      out.push({ version: name.split(":").pop()!, entries: keys.length, complete: keys.some((k) => k.url.endsWith("/copy-complete")), newerPage: !!kept && (await kept.text()).includes("newer-build") });
    }
    return out;
  }) as Promise<Copy[]>;

/** open the app with a network and wait until one whole copy of `version` (or of any, if not given) is all there is */
async function takeCopy(version?: string): Promise<Copy[]> {
  return visit(async (page) => {
    await page.goto(url, { waitUntil: "load" });
    await page.waitForFunction(() => navigator.serviceWorker.getRegistration().then((r) => !!r?.active), undefined, { timeout: 20000 });
    let got: Copy[] = [];
    for (let i = 0; i < 80; i++) {
      got = await copies(page);
      if (got.length === 1 && got[0].complete && (!version || got[0].version === version)) break;
      await page.waitForTimeout(250);
    }
    return got;
  });
}

/** open the app with the server gone: it must come up, sing, open every tab and survive a reload */
async function useWithNoNetwork(label: string, newer: boolean): Promise<void> {
  await visit(async (page) => {
    const errors: string[] = [];
    // two requests are meant to fail here: the page asking for a newer file list, and Analyze
    // asking the dev server whether it has an isolator
    const expected = (address: string) => address.endsWith("/offline.json") || address.endsWith("/api/separate");
    page.on("console", (m) => m.type() === "error" && !expected(m.location().url) && errors.push(m.text()));
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    try {
      await page.goto(url, { waitUntil: "load", timeout: 20000 });
      await page.waitForSelector(".app", { timeout: 15000 });
    } catch (e) {
      return fail(`${label}: the app did not open with no network (${e instanceof Error ? e.message.split("\n")[0] : e})`);
    }
    const isNewer = await page.evaluate(() => !!document.querySelector('meta[name="newer-build"]'));
    if (isNewer !== newer) fail(`${label}: the page shown is the ${isNewer ? "newer" : "older"} build's`);
    await page.getByText("Sing it", { exact: true }).first().click();
    await page.waitForTimeout(1500);
    const audio = await page.evaluate(() => (window as unknown as { __chimeraEngine?: { ctx?: AudioContext } }).__chimeraEngine?.ctx?.state);
    if (audio !== "running") fail(`${label}: a take did not start the voice (audio ${audio})`);
    for (const tab of ["Analyze", "Sing", "Speak", "Play", "Beatbox", "Coach"]) {
      await page.getByText(tab, { exact: true }).first().click();
      await page.waitForTimeout(1000);
    }
    await page.reload({ waitUntil: "load" });
    await page.waitForSelector(".app", { timeout: 15000 }).catch(() => fail(`${label}: a reload with no network lost the app`));
    if (errors.length) fail(`${label}: ${errors.length} error(s) in the console: ${errors.slice(0, 3).join(" | ")}`);
    console.log(`${label}: the ${isNewer ? "newer" : "first"} build opens, sings, shows every tab and reloads`);
  });
}

try {
  const listed = ((await Bun.file(join(dist, "offline.json")).json()) as { files: string[] }).files.length;

  let server = serve(false);
  const first = await takeCopy();
  server.stop(true);
  if (first.length !== 1 || !first[0].complete || first[0].entries !== listed + 1) fail(`first visit: the copy is not the whole build (${JSON.stringify(first)}; the build lists ${listed} files)`);
  else console.log(`first visit: the copy holds all ${listed} files of the build`);
  await useWithNoNetwork("no network", false);

  server = serve(true);
  const second = await takeCopy(NEW);
  server.stop(true);
  if (second.length !== 1 || second[0].version !== NEW || !second[0].complete || !second[0].newerPage) fail(`a newer build, opened once: the copy was not replaced by it (${JSON.stringify(second)})`);
  else console.log("a newer build, opened once: its copy replaced the first");
  await useWithNoNetwork("no network, after the newer build", true);
} finally {
  rmSync(profile, { recursive: true, force: true });
}

console.log(failures.length ? `offline check: ${failures.length} failure(s)` : "offline check: passed");
process.exit(failures.length ? 1 : 0);
