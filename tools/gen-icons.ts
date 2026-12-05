/**
 * The installed app's icons, drawn from the mark the browser tab already shows (index.html's
 * favicon: an amber stroke on black), so there is one mark and no image to keep in step by hand.
 *
 *   bun tools/gen-icons.ts        (CHIMERA_CHROME=<a Chromium> when Playwright's own is not installed)
 *
 * Writes public/icons/:
 * - icon-192.png, icon-512.png: rounded, clear outside the corners; a desktop or a launcher shows
 *   them as they are.
 * - icon-maskable-512.png: square to the edge, the mark inside the middle of it, for a launcher
 *   that cuts its own shape out (Android's circle keeps the middle 80 %).
 * - apple-touch-icon.png: 180 px, square and solid. iOS rounds the corners itself and paints
 *   anything clear black.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { chromium } from "playwright-core";

const OUT = new URL("../public/icons/", import.meta.url).pathname;
const MARK = `<path d="M9 22c2-9 12-13 15-6" stroke="#F2CF5B" stroke-width="3" fill="none" stroke-linecap="round"/>`;

/** `rx`: the corner radius of the black ground, of 32; `scale`: the mark's size about the middle */
const svg = (size: number, rx: number, scale: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 32 32"><rect width="32" height="32" rx="${rx}" fill="#000"/><g transform="translate(16 16) scale(${scale}) translate(-16.5 -17)">${MARK}</g></svg>`;

const ICONS: { file: string; size: number; rx: number; scale: number }[] = [
  { file: "icon-192.png", size: 192, rx: 6, scale: 1 },
  { file: "icon-512.png", size: 512, rx: 6, scale: 1 },
  { file: "icon-maskable-512.png", size: 512, rx: 0, scale: 0.8 },
  { file: "apple-touch-icon.png", size: 180, rx: 0, scale: 0.95 },
];

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHIMERA_CHROME || undefined });
for (const icon of ICONS) {
  const page = await browser.newPage({ viewport: { width: icon.size, height: icon.size }, deviceScaleFactor: 1 });
  await page.setContent(`<body style="margin:0;background:transparent">${svg(icon.size, icon.rx, icon.scale)}</body>`);
  writeFileSync(`${OUT}${icon.file}`, await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: icon.size, height: icon.size } }));
  await page.close();
  console.log(`${icon.file}: ${icon.size} px`);
}
await browser.close();
