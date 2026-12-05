// One corpus title in headless Chromium (play.html, &load): finds the title screen (first frame
// whose middle band has many colours), runs the title's steps, then clicks through the story for
// STORY seconds while measuring the program's CPU (vnhost_load_busy, as game.html). Writes OUT/result.json,
// console.log and PNGs (title, steps, story-N, last).
//
//   node tests/corpus.mjs URL OUT [STEPS]
//
// STEPS (client-area pixels of the game window, run once the title shows):
//   "click:x,y wait:3 key:Return wait:5" (move:x,y: the mouse only) ; default: nothing (story clicks start right away)
// env: PRE=x,y / PRE_KEYS=0 (see below), TITLE_STILL=2 (seconds the title holds still), STORY=60 (story seconds), TITLE_MAX=120 (give up on the title),
// TITLE_AT=s (the title from then on even with few colours: 操心術外伝's dark menu on black), STORY_AT=x,y (story clicks,
// default centre of the bottom fifth), IDLE=s (that long more without a click: idleCores, a still screen's CPU), CHROME_ARGS, PLAYWRIGHT,
// TITLE_SIG / STORY_SIG (the screens expected: tests/corpus/sig.mjs; titleMatch, storyMatch), STUCK_S=30 (no answer from the page that long: pageStuck, stuck.txt, out), STUCK_STACK=1 (the debugger on, for stuck.txt's stack), STUCK_TRACE=1 (Chrome's trace then: trace.json.gz); a crashed page ends the run at once (crashed, the result so far)
const pw = await import(process.env.PLAYWRIGHT ?? "playwright");
const { chromium } = pw.default ?? pw;
import { mkdirSync, appendFileSync, writeFileSync } from "node:fs";
import { storyShot, settled, stillMax } from "./corpus/story.mjs";
import { sigSame } from "./corpus/sig.mjs";
import { driver, png } from "./corpus/drive.mjs";

const [url, out, steps = ""] = process.argv.slice(2);
const STORY = Number(process.env.STORY ?? 60);
const TITLE_MAX = Number(process.env.TITLE_MAX ?? 120);
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const now = () => (Date.now() - t0) / 1000;
const logFile = `${out}/console.log`;
writeFileSync(logFile, "");
const res = { url, steps, title: null, errors: [], shots: [] };
const save = () => writeFileSync(`${out}/result.json`, JSON.stringify(res, null, 1));
const args = ["--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader", "--enable-features=Vulkan",
  ...(process.env.CHROME_ARGS ?? "").split(" ").filter(Boolean)];
const browser = await chromium.launch({ args });
// Japanese games check the time zone (Siglus: "Japan only")
const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, timezoneId: process.env.TZ_ID ?? "Asia/Tokyo", locale: "ja-JP" });
let crashed = false, exited = false;
// (stuck: the run is being ended, by the watchdog below or a crash)
let answered = Date.now(), stuck = false;
const later = (s, v) => new Promise((r) => setTimeout(() => r(v), s * 1000));
page.on("console", (m) => {
  const t = m.text();
  appendFileSync(logFile, `${now().toFixed(1).padStart(7)} [${m.type()}] ${t}\n`);
  if (/Unhandled exception|unimplemented function|page fault|panicked|RuntimeError|wine: |abort/i.test(t) && res.errors.length < 40)
    res.errors.push(t.slice(0, 300));
  if (/quit|exited/i.test(t) && /game|root/i.test(t)) exited = true;
});
page.on("pageerror", (e) => { appendFileSync(logFile, `[pageerror] ${e.message}\n`); res.errors.push("pageerror: " + e.message.slice(0, 200)); });
// (a crashed page answers nothing more, its waits never end: the result so far, and out.
// V8 running out of memory compiling one of koji's functions ended pages so, 3e424b3d)
page.on("crash", async () => {
  crashed = true;
  res.errors.push(`page crashed at ${now().toFixed(1)} s`);
  if (stuck) return;
  stuck = true;
  process.on("uncaughtException", () => {});
  process.on("unhandledRejection", () => {});
  res.crashed = true;
  save();
  await Promise.race([browser.close().catch(() => {}), later(10)]);
  process.exit(0);
});
await page.goto(url);
// (SAKE_SHIRUSU=1: the page keeps sake's shirusu lines apart from the console,
// web/src/shirusu.ts; they are taken every 2 s, in order, into shirusu.log)
let shirusuChain = Promise.resolve();
const drainShirusu = () =>
  (shirusuChain = shirusuChain.then(async () => {
    // (at most 10 s: a stuck page has nothing more to give)
    const s = await Promise.race([page.evaluate(() => window.masuShirusuTake?.() ?? "").catch(() => ""), later(10, "")]);
    if (s) appendFileSync(`${out}/shirusu.log`, s + "\n");
  }));
const shirusuTimer = setInterval(() => void drainShirusu(), 2000);
// (CORPUS_CRASH_S: the page crashed that many seconds in, by DevTools: tests/corpus-stuck-browser.mjs)
if (process.env.CORPUS_CRASH_S)
  setTimeout(() => page.context().newCDPSession(page).then((c) => c.send("Page.crash")).catch(() => {}), Number(process.env.CORPUS_CRASH_S) * 1000);
// (a page that stops answering, its thread stuck inside sake or a script: every wait above
// would wait for good and the title leave no result. After STUCK_S seconds without an answer:
// where the page's thread is (DevTools' pause, stuck.txt), the result so far, and out)
const STUCK_S = Number(process.env.STUCK_S ?? 30);
const watchdog = setInterval(async () => {
  if (stuck) return;
  if (await Promise.race([page.evaluate(() => 1).then(() => true, () => true), later(5, false)])) answered = Date.now();
  if (stuck || Date.now() - answered < STUCK_S * 1000) return;
  stuck = true;
  // (the run's own waits fail once the browser is closed below: this ends it instead)
  process.on("uncaughtException", () => {});
  process.on("unhandledRejection", () => {});
  res.pageStuck = Number(((answered - t0) / 1000).toFixed(1));
  res.errors.push(`page stopped answering at ${res.pageStuck} s`);
  save();
  writeFileSync(`${out}/stuck.txt`, `the page's thread at ${now().toFixed(1)} s (last answer at ${res.pageStuck} s):\n${await stuckStack()}\n`);
  await stuckTrace();
  await Promise.race([browser.close().catch(() => {}), later(10)]);
  process.exit(0);
}, 2000);
// (STUCK_TRACE=1: Chrome's trace of every process, kept as a ring from the start, written as
// trace.json.gz when the page is stuck: what the page's thread was doing outside scripts, a
// wait for another process, for one)
const traceEarly = process.env.STUCK_TRACE === "1"
  ? browser.newBrowserCDPSession().then(async (c) => {
      await c.send("Tracing.start", {
        transferMode: "ReturnAsStream", streamCompression: "gzip",
        traceConfig: {
          recordMode: "recordContinuously", traceBufferSizeInKb: 400_000,
          includedCategories: ["toplevel", "ipc", "mojom", "blink", "v8", "v8.wasm", "gpu", "base", "renderer.scheduler",
            "devtools.timeline", "disabled-by-default-devtools.timeline", "disabled-by-default-ipc.flow", "loading", "netlog"],
        },
      });
      return c;
    }).catch((e) => (appendFileSync(logFile, `[trace] not started: ${e}\n`), null))
  : Promise.resolve(null);
async function stuckTrace() {
  const c = await traceEarly;
  if (!c) return;
  const go = async () => {
    const done = new Promise((r) => c.once("Tracing.tracingComplete", r));
    await c.send("Tracing.end");
    const { stream } = await done;
    const parts = [];
    for (;;) {
      const r = await c.send("IO.read", { handle: stream, size: 1 << 20 });
      parts.push(Buffer.from(r.data, r.base64Encoded ? "base64" : "utf8"));
      if (r.eof) break;
    }
    await c.send("IO.close", { handle: stream });
    writeFileSync(`${out}/trace.json.gz`, Buffer.concat(parts));
  };
  await Promise.race([go().catch((e) => appendFileSync(logFile, `[trace] not written: ${e}\n`)), later(60)]);
}
// (pause the page's thread: its frames, innermost first. DevTools' pause reaches a thread
// that runs on and on, but turning the debugger on needs the thread itself: STUCK_STACK=1 turns
// it on as the run starts, before it is needed)
const cdpEarly = process.env.STUCK_STACK === "1"
  ? page.context().newCDPSession(page).then(async (c) => (await c.send("Debugger.enable"), c)).catch(() => null)
  : Promise.resolve(null);
async function stuckStack() {
  try {
    const cdp = await cdpEarly;
    if (!cdp) return "(no stack: STUCK_STACK=1 not set)";
    const paused = new Promise((r) => cdp.once("Debugger.paused", r));
    const go = async () => {
      await cdp.send("Debugger.pause");
      const p = await paused;
      return p.callFrames.map((f) => `  ${f.functionName || "(anonymous)"} ${f.url || f.location.scriptId}:${f.location.lineNumber + 1}:${(f.location.columnNumber ?? 0) + 1}`).join("\n");
    };
    return await Promise.race([go(), later(15, "(it did not pause in 15 s: waiting outside scripts)")]);
  } catch (e) {
    return `(no stack: ${e})`;
  }
}

const game = driver(page);
const { frame, click, key, sleep } = game;
async function shot(name) {
  const f = await frame(true);
  if (!f || f.err || !f.data) return f;
  writeFileSync(`${out}/${name}.png`, png(f.w, f.h, Buffer.from(f.data, "base64")));
  res.shots.push(name);
  delete f.data;
  return f;
}

// 1. the title
// before the title: a launcher or settings dialog (PRE=x,y clicks there every 3 s; otherwise
// Return every 6 s from 12 s on, which takes a dialog's default button; a small window is a
// dialog however many colours its text has: Softpal's ウインドウモード dialog)
let last = null, firstFrame = null, lastPre = 0;
// (games are 544x416 and up: RPG Maker VX Ace's RGSS3 screen, レイラのエクスタシティ冒険記)
const small = (f) => f.w < 540 || f.h < 400;
const PRE = process.env.PRE?.split(",").map(Number);
const TITLE_AT = Number(process.env.TITLE_AT ?? 0);
const TITLE_SIG = process.env.TITLE_SIG || "", STORY_SIG = process.env.STORY_SIG || "";
while (now() < TITLE_MAX && !crashed) {
  await sleep(1);
  const f = await frame(false);
  if (!f || f.err) continue;
  last = f;
  if (PRE?.length === 2 && now() - lastPre >= 3) { lastPre = now(); await click(PRE[0], PRE[1]); }
  else if (!PRE && process.env.PRE_KEYS !== "0" && now() > 12 && now() - lastPre >= 6 && (f.colors <= 300 || small(f))) { lastPre = now(); await key("Return"); }
  if (firstFrame === null && f.w > 32) firstFrame = now();
  // (a small window with many colours is a launcher or a settings dialog: CatSystem2's
  // フルスクリーン/ウィンドウ bar, AdvHD's 390x453 dialog)
  // (TITLE_SIG: the title is the screen with that signature, not any with many colours: a
  // warning page or a logo has many too; winspeed.tsv title_sig, shots.py sig)
  if (f.colors > 300 && !small(f) && (!TITLE_SIG || sigSame(TITLE_SIG, f.sig))) { res.title = now(); break; }
  // (TITLE_AT=s: a title with few colours, a dark menu on black: the title from then on)
  if (TITLE_AT && now() >= TITLE_AT && !small(f)) { res.title = now(); break; }
}
// the title is drawn: wait until it holds still for TITLE_STILL s (menus fade in; titles.tsv's
// title_still, 2 by default), at most stillMax s
if (res.title !== null) {
  const need = Number(process.env.TITLE_STILL || 2), hashes = [];
  for (const t = now(); now() - t < stillMax(need) && !crashed; ) {
    await sleep(1);
    const f = await frame(false);
    if (!f || f.err) continue;
    hashes.push(f.hash);
    if (settled(hashes, need)) break;
  }
  res.titleStill = now();
}
res.firstWindow = firstFrame;
if (last) res.size = [last.w, last.h];
if (res.title === null) {
  await shot("notitle");
  // every guest thread's state now (kura's crash log snapshot): where a stalled start waits
  const snap = await page
    .evaluate(() => {
      const m = window.vnvmSake;
      const p = m?._vnhost_crashlog_info?.();
      const n = p ? m._vnhost_crashlog_snapshot() >>> 0 : 0;
      if (!n) return null;
      const at = new Uint32Array(m.wasmMemory.buffer, p >>> 0, 16)[8] >>> 0;
      return new TextDecoder().decode(new Uint8Array(m.wasmMemory.buffer, at, n).slice());
    })
    .catch((e) => `(snapshot failed: ${e})`);
  if (snap) writeFileSync(`${out}/threads.txt`, snap);
  res.d3d = last?.d3d ?? false;
  save();
  clearInterval(shirusuTimer);
  clearInterval(watchdog);
  await drainShirusu();
  await browser.close();
  process.exit(0);
}
const tf = await shot("title");
res.d3d = tf?.d3d ?? false;
res.titleHash = tf?.hash ?? null;
res.titleSig = tf?.sig ?? null;
// (whether it is the screen expected: null when none is)
res.titleMatch = TITLE_SIG ? sigSame(TITLE_SIG, tf?.sig) : null;
save();

// 2. the title's steps
for (const s of steps.split(/[ ;]+/).filter(Boolean)) {
  const [op, a = ""] = s.split(":");
  if (op === "click") { const [x, y] = a.split(",").map(Number); await click(x, y); }
  else if (op === "move") { const [x, y] = a.split(",").map(Number); await game.move(x, y); }
  else if (op === "wait") await sleep(Number(a));
  else if (op === "key") await key(a);
  else if (op === "shot") await shot(a);
}
// (the screen the steps lead to: compared with Windows' steps.png, tests/corpus/golden)
await shot("steps");

// 3. the story: clicks every 2 s, CPU over STORY seconds
const [sx, sy] = (process.env.STORY_AT ?? "").split(",").map(Number);
const view = game.view();
const storyAt = sx ? [sx, sy] : [Math.round(view[2] - view[0]) / 2, Math.round((view[3] - view[1]) * 0.85)];
const b0 = (await frame(false))?.busy ?? 0, s0 = now();
const hashes = new Set(), storySigs = [];
for (let s = 0; s < STORY && !crashed; s += 2) {
  await click(storyAt[0], storyAt[1]);
  await sleep(2);
  // (every 20 s and at the end: check.py's story wants two screens, which the default 30 s
  // gave only one of when the shots were every 20 s alone)
  if (storyShot(s, STORY)) {
    const f = await shot(`story-${s + 2}`);
    if (f?.hash !== undefined) hashes.add(f.hash);
    if (f?.sig) storySigs.push(f.sig);
  }
}
const f1 = await frame(false);
res.storyCores = f1 && !f1.err ? (f1.busy - b0) / 1000 / (now() - s0) : null;
res.storyFrames = hashes.size;
// (IDLE seconds more without a click: the program's CPU on a still screen, a line waiting for
// its click; #121)
const IDLE = Number(process.env.IDLE ?? 0);
if (IDLE > 0 && !crashed && f1 && !f1.err) {
  const t0 = now();
  await sleep(IDLE);
  const f2 = await frame(false);
  res.idleCores = f2 && !f2.err ? (f2.busy - f1.busy) / 1000 / (now() - t0) : null;
}
// the story screens left the title (the steps started the game)
res.leftTitle = [...hashes].some((h) => h !== res.titleHash);
// (left for the screen expected after the title, STORY_SIG: a story page, not a menu or the
// title again; null when none is expected)
res.storySigs = storySigs;
res.storyMatch = STORY_SIG ? storySigs.some((g) => sigSame(STORY_SIG, g)) : null;
res.crashed = crashed;
res.end = now();
save();
clearInterval(shirusuTimer);
clearInterval(watchdog);
await drainShirusu();
await browser.close();
