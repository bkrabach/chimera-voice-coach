/**
 * Writes `offline.json` into a build: the build's own file list and a hash of it, which the page
 * reads to take its copy for use with no network (src/pwa/register.ts). The list is exactly what
 * was built, so nothing is listed by hand. Runs when the build is on disk (the public files are
 * copied by then).
 *
 * Kept out of the copy: source maps (two thirds of a build, and no use to a singer), the service
 * worker (the browser keeps that itself), this list (a copy of it would answer for ever), and
 * `shows/` (pre-rendered duets: big, never in git, fetched when asked for).
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Plugin } from "vite";

/** every file under `dir`, as paths from it with forward slashes */
function filesUnder(dir: string, prefix = ""): string[] {
  return readdirSync(join(dir, prefix), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? filesUnder(dir, `${prefix}${e.name}/`) : [`${prefix}${e.name}`]));
}

export function installablePlugin(): Plugin {
  let out = "dist";
  return {
    name: "chimera-installable",
    apply: "build",
    configResolved(config) {
      out = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const files = filesUnder(out)
        .filter((f) => f !== "sw.js" && f !== "offline.json" && !f.endsWith(".map") && !f.startsWith("shows/"))
        .sort();
      const hash = createHash("sha256");
      for (const f of files) hash.update(f).update(readFileSync(join(out, f)));
      // the page is kept under the folder's own address, which is what a visit asks for
      const list = files.map((f) => (f === "index.html" ? "./" : f));
      writeFileSync(join(out, "offline.json"), JSON.stringify({ version: hash.digest("hex").slice(0, 16), files: list }));
    },
  };
}
