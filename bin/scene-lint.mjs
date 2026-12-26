#!/usr/bin/env node
/*
 * scene-lint: open a three.js page in headless Chrome and check its scene with lintScene (src/lint.js).
 *
 *   scene-lint [dir | url] [--page index.html] [--hook __sceneLint] [--json] [--shots <dir>] [--only signs,people,floors]
 *              [--area <name>] [--step 0.25] [--min-step 0.01] [--max-step 0.3] [--min-cut 0.03] [--headroom 1.9]
 *              [--curbs 0.15,0.13] [--probe "x,z;x,z"] [--size 1280x720] [--timeout 300] [--config scene-lint.config.json]
 *              [--chrome <path>] [--chrome-args "<flags>"] [--wait-for-chrome] [--confirm-flicker]
 *              [--surface-diff 12] [--surface-patch 35]
 *
 * A directory (default ".") is served over http on 127.0.0.1 and --page opened from it; a URL is opened as is. The page
 * must set a global hook (window.__sceneLint, or --hook) to { THREE, scene, areas?, paths?, roads?, people?, peopleMeshes?, seeds?,
 * isSign?, locate?, options?, camera?(from, to) } (or to a function returning one, or a promise of one). camera() is
 * only for --shots: it points the view from `from` to `to` ([x, y, z]), renders, and returns a data URL or a canvas
 * (or nothing, and the page is screenshotted).
 *
 * Settings come from scene-lint.config.json in the working directory (or --config), then the hook's own `options`,
 * then the flags. Exits 1 when it finds anything, 0 when the scene is clean, 2 on an error.
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { lintScene } from "../src/lint.js";

const T0 = Date.now(), log = (...a) => console.error(...a);
const die = (msg) => { console.error(`scene-lint: ${msg}`); process.exit(2); };

/* ---- flags and config ---- */
const BOOL = new Set(["json", "wait-for-chrome", "confirm-flicker", "help"]), flags = {}, pos = [];
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (!a.startsWith("--")) { pos.push(a); continue; }
  const k = a.slice(2);
  if (BOOL.has(k)) flags[k] = true; else if (i + 1 < process.argv.length) flags[k] = process.argv[++i]; else die(`--${k} needs a value`);
}
if (flags.help) { console.log(fs.readFileSync(new URL(import.meta.url), "utf8").split("*/")[0].replace(/^#!.*\n\/\*\n?/, "").replace(/^ \* ?/gm, "")); process.exit(0); }
const cfgFile = flags.config || (fs.existsSync("scene-lint.config.json") ? "scene-lint.config.json" : null);
const cfg = cfgFile ? JSON.parse(fs.readFileSync(cfgFile, "utf8")) : {};
const get = (k, fallback) => flags[k] ?? cfg[k] ?? fallback;
const target = pos[0] || cfg.target || ".";
const HOOK = get("hook", "__sceneLint"), PAGE = get("page", "index.html"), SHOTS = get("shots", null), JSON_OUT = !!(flags.json || cfg.json);
const [W, H] = String(get("size", "1280x720")).split("x").map(Number);
const TIMEOUT = +get("timeout", 300) * 1000;
const list = (s) => (Array.isArray(s) ? s : String(s).split(",").filter(Boolean));
// options for lintScene: the config's `options`, then the flags (the hook's own options are merged in the page, under these)
const opts = { ...(cfg.options || {}) };
const NUM = { step: "step", "min-step": "minStep", "max-step": "maxStep", "min-cut": "minCut", headroom: "headroom", "sign-margin": "signMargin", "surface-diff": "surfaceDiff", "surface-patch": "surfacePatch" };
for (const [f, k] of Object.entries(NUM)) if (flags[f] != null) opts[k] = +flags[f];
if (flags.only) opts.only = list(flags.only);
if (flags.area) opts.area = flags.area;
if (flags.curbs != null) opts.curbs = list(flags.curbs).map(Number);
if (flags.probe) opts.probe = flags.probe.split(";").map((p) => p.split(",").map(Number));
if (flags["confirm-flicker"] || cfg.confirmFlicker) opts.confirmFlicker = true;
for (const [f, k] of Object.entries({ "flicker-gap": "flickerGap", "flicker-min-area": "flickerMinArea", "confirm-mix": "confirmMix" })) if (flags[f] != null) opts[k] = +flags[f];

/* ---- optional: wait for another headless Chrome to finish (for machines that can only run one at a time) ---- */
if (flags["wait-for-chrome"] || cfg.waitForChrome) {
  // (one that's busy: 10% of a core or more with its child processes; one left open and idle isn't worth waiting for)
  const other = () => {
    try {
      const all = execFileSync("ps", ["-axo", "pid=,ppid=,%cpu=,command="], { maxBuffer: 1 << 26 }).toString().trim().split("\n").map((l) => l.trim().match(/^(\d+)\s+(\d+)\s+([\d.,]+)\s+(.*)$/)).filter(Boolean);
      const heads = new Set(all.filter((p) => /chrom/i.test(p[4]) && p[4].includes("--headless")).map((p) => p[1]));
      return all.reduce((s, p) => s + (heads.has(p[1]) || heads.has(p[2]) ? parseFloat(p[3].replace(",", ".")) : 0), 0) >= 10;
    } catch { return false; }
  };
  for (let waited = 0; other(); waited += 10) {
    if (waited >= 1200) die("another headless Chrome has been busy for 20 min; giving up");
    if (waited % 30 === 0) log(`scene-lint: another headless Chrome is busy; waiting (${waited} s so far)`);
    await new Promise((r) => setTimeout(r, 10000));
  }
}

/* ---- the page: a URL, or a directory served here ---- */
let server = null, url;
if (/^https?:\/\//.test(target)) url = target;
else {
  const ROOT = path.resolve(target);
  if (!fs.existsSync(ROOT) || !fs.statSync(ROOT).isDirectory()) die(`${target} is not a directory or a URL`);
  const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json",
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml", ".ktx2": "image/ktx2",
    ".hdr": "application/octet-stream", ".wasm": "application/wasm", ".wav": "audio/wav", ".mp3": "audio/mpeg", ".m4a": "audio/mp4",
    ".gltf": "model/gltf+json", ".glb": "model/gltf-binary", ".bin": "application/octet-stream" };
  server = http.createServer((req, res) => {
    const file = path.join(ROOT, decodeURIComponent(new URL(req.url, "http://x").pathname));
    const rel = path.relative(ROOT, file);
    if (rel.startsWith("..") || path.isAbsolute(rel) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.statusCode = 404; return res.end(); }
    res.setHeader("Content-Type", TYPES[path.extname(file).toLowerCase()] || "application/octet-stream");
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${server.address().port}/${PAGE.replace(/^\//, "")}`;
}

/* ---- Chrome ---- */
let puppeteer;
try { puppeteer = (await import("puppeteer-core")).default; } catch { die("the CLI needs puppeteer-core: npm install puppeteer-core"); }
const chromePath = get("chrome", process.env.CHROME);
const chromeArgs = ["--ignore-gpu-blocklist", ...(process.platform === "darwin" ? ["--use-angle=metal"] : []),
  ...String(get("chrome-args", process.env.CHROME_ARGS || "")).split(" ").filter(Boolean)];
let browser;
try {
  browser = await puppeteer.launch({ ...(chromePath ? { executablePath: chromePath } : { channel: "chrome" }), headless: true, protocolTimeout: 0, args: chromeArgs });
} catch (e) { server?.close(); die(`could not start Chrome (${e.message.split("\n")[0]}); set CHROME=<path> or --chrome <path>`); }

let code = 0;
try {
  const page = await browser.newPage();
  await page.setViewport({ width: W, height: H });
  page.on("pageerror", (e) => console.error("page error:", e.message));
  await page.goto(url, { waitUntil: "load" });
  log(`scene-lint: waiting for window.${HOOK} ...`);
  await page.waitForFunction((h) => !!window[h], { timeout: TIMEOUT, polling: 500 }, HOOK);
  // resolve the hook (an object, a function returning one, or a promise) once, and keep it for the stills
  await page.evaluate(async (h) => { let v = window[h]; if (typeof v === "function") v = await v(); window.__sceneLintResolved = await v; }, HOOK);
  log(`scene-lint: scene ready in ${((Date.now() - T0) / 1000).toFixed(0)} s; checking ...`);
  const result = await page.evaluate((src, opts) => {
    const h = window.__sceneLintResolved, lint = (0, eval)(`(${src})`);
    if (!h || !h.THREE || !h.scene) throw new Error("the hook must give at least { THREE, scene }");
    // --confirm-flicker: pictures from the hook's camera(), which must return the canvas it drew on (not a promise)
    let render = h.render;
    // (and the surfaces check's, when there is such a camera)
    const only = opts.only || h.options?.only, color = !only || only.includes("surfaces");
    if (!render && (opts.confirmFlicker || (color && (h.paths || h.roads))) && typeof h.camera === "function") {
      const cv = document.createElement("canvas"); cv.width = 320; cv.height = 180; const c2 = cv.getContext("2d", { willReadFrequently: true });
      render = (from, to) => {
        const r = h.camera(from, to);
        if (!r || typeof r.then === "function" || !(r.getContext || r instanceof HTMLCanvasElement)) { if (!opts.confirmFlicker) return null; throw new Error("--confirm-flicker needs camera(from, to) to return its canvas, not a promise"); }
        c2.drawImage(r, 0, 0, 320, 180); return c2.getImageData(0, 0, 320, 180);
      };
    }
    return lint({ ...h, render, options: { ...(h.options || {}), ...opts } });
  }, lintScene.toString(), opts);
  const issues = result.issues;
  if (SHOTS) {
    const can = await page.evaluate(() => typeof window.__sceneLintResolved.camera === "function");
    if (!can) log("scene-lint: --shots needs a camera(from, to) function on the hook; no stills saved");
    else {
      fs.mkdirSync(SHOTS, { recursive: true });
      for (const [n, is] of issues.entries()) {
        let data = await page.evaluate(async (c) => {
          const r = await window.__sceneLintResolved.camera(c.from, c.to);
          return typeof r === "string" ? r : r && r.toDataURL ? r.toDataURL("image/jpeg", 0.85) : null;
        }, is.cam);
        const buf = data ? Buffer.from(data.split(",")[1], "base64") : await page.screenshot({ type: "jpeg", quality: 85 });
        is.shot = path.join(SHOTS, `${String(n + 1).padStart(3, "0")}-${is.type}.jpg`);
        fs.writeFileSync(is.shot, buf);
      }
    }
  }
  const secs = (Date.now() - T0) / 1000;
  if (JSON_OUT) console.log(JSON.stringify({ seconds: +secs.toFixed(0), stats: result.stats, issues }, null, 1));
  else report(issues, result.stats, secs);
  code = issues.length ? 1 : 0;
} catch (e) { console.error(`scene-lint: ${e.message}`); code = 2; }
finally { await browser.close(); server?.close(); }
process.exit(code);

function report(issues, stats, secs) {
  const f = (v, n = 2) => (typeof v === "number" ? v.toFixed(n) : v);
  const st = Object.entries(stats).filter(([, v]) => !Array.isArray(v)).map(([k, v]) => `${k} ${v}`).join(", ");
  console.log(`scene-lint: ${issues.length} issue(s) in ${secs.toFixed(0)} s  (${st})\n`);
  for (const s of stats.floorsSkipped || []) console.log(`floors not checked: ${s}`);
  for (const s of stats.probe || []) console.log(`probe: ${s}`);
  // the project's own coordinates (from locate()), if any
  const extra = (p) => Object.entries(p).filter(([k]) => !"xyz".includes(k)).map(([k, v]) => `${k} ${f(v)}`).join(", ");
  // issues alike but for their numbers (the same defect repeated along a wall or a platform) are listed once, with where the others are
  const key = (is) => [is.type, is.area, is.what.replace(/[-+]?[0-9.]+/g, "#"), (is.objects || []).join("|").replace(/[0-9]+ of/g, "# of")].join("/");
  const groups = new Map();
  issues.forEach((is, n) => { const k = key(is); if (!groups.has(k)) groups.set(k, []); groups.get(k).push([is, n]); });
  let g = 0;
  for (const list of groups.values()) {
    const [is, n] = list[0], p = is.at, ex = extra(p);
    console.log(`${++g}. ${is.type.toUpperCase()}  ${is.area || "(outside the areas)"}  —  ${is.what}${list.length > 1 ? `  [x${list.length}]` : ""}`);
    console.log(`   at world ${f(p.x)}, ${f(p.y)}, ${f(p.z)}${ex ? `  (${ex})` : ""}`);
    for (const o of is.objects || []) console.log(`   - ${o}`);
    if (list.length > 1) console.log(`   and ${list.length - 1} more like it: ${list.slice(1).map(([q]) => `${extra(q.at) || `x ${f(q.at.x, 1)} z ${f(q.at.z, 1)}`} (${f(q.amount)})`).join(", ")}`);
    if (is.shot) console.log(`   still: ${is.shot}${list.length > 1 ? ` (#${n + 1}; the others are numbered as in --json)` : ""}`);
  }
  if (!issues.length) console.log("No issues found.");
}
