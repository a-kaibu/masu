// A title's scene record (tests/scenes/<id>/record.json, what real Windows did and showed:
// tests/scenes/winscene.py) played in masu, in headless Chromium: the same inputs, each sent once
// the game has got to the screen Windows showed before it. Nothing waits for a number of seconds:
// an arrival is the game's screen matching Windows' NAME.png (tests/corpus/compare.mjs, the
// cell-average comparison of shots.py: a small difference in colours goes through), twice in a
// row half a second apart. The first arrival the game does not get to in ARRIVE_MAX seconds ends
// the run there; tests/scenes/scenes.py check says which stage that was.
//
//   node tests/scenes.mjs URL RECORD_DIR OUT
//
// URL is play.html with the game (tests/scenes/run.py makes it). The browser's profile is a new
// folder under the system's temporary folder, removed at the end: the game's saves (OPFS) live
// there, apart from any other run, and stay while the game is quit and started again (the same
// page address again, after the page has left it: play.html goes back to the list once the
// game has ended and its saves are kept).
// OUT gets scenes.json ({arrived: {NAME: seconds after its input}, missed: {name, why}, error}),
// NAME.png for each arrival (the frame that matched), NAME-closest.png for the one missed (the
// frame closest to Windows'), console.log.
// env: ARRIVE_MAX (120: masu starts and loads slower than Windows), QUIT_MAX (60), PLAYWRIGHT.
const pw = await import(process.env.PLAYWRIGHT ?? "playwright");
const { chromium } = pw.default ?? pw;
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { driver, png, rgbOf } from "./corpus/drive.mjs";
import { compare } from "./corpus/compare.mjs";
import { decodePng } from "./corpus/png.mjs";

const [url, recordDir, out] = process.argv.slice(2);
const ARRIVE_MAX = Number(process.env.ARRIVE_MAX ?? 120);
const QUIT_MAX = Number(process.env.QUIT_MAX ?? 60);
const record = JSON.parse(readFileSync(join(recordDir, "record.json"), "utf8"));
if (record.error) throw new Error(`the record is not whole: ${record.error}`);
mkdirSync(out, { recursive: true });
const t0 = Date.now();
const now = () => (Date.now() - t0) / 1000;
writeFileSync(`${out}/console.log`, "");
const res = { url, arrived: {}, missed: null, error: null };
const save = () => writeFileSync(`${out}/scenes.json`, JSON.stringify(res, null, 1));

const profile = mkdtempSync(join(tmpdir(), "masu-scenes-"));
const context = await chromium.launchPersistentContext(profile, {
  args: ["--enable-unsafe-webgpu", "--use-webgpu-adapter=swiftshader", "--enable-features=Vulkan"],
  viewport: { width: 1280, height: 720 },
  // (Japanese games check the time zone: Siglus' "Japan only")
  timezoneId: "Asia/Tokyo",
  locale: "ja-JP",
});
const page = context.pages()[0] ?? (await context.newPage());
page.on("console", (m) => appendFileSync(`${out}/console.log`, `${now().toFixed(1).padStart(7)} [${m.type()}] ${m.text()}\n`));
page.on("pageerror", (e) => appendFileSync(`${out}/console.log`, `${now().toFixed(1).padStart(7)} [pageerror] ${e.message}\n`));
let crashed = false;
page.on("crash", () => (crashed = true));
const game = driver(page);
const playing = () => new URL(page.url()).pathname.endsWith("/play.html");

/** the game's frame as {w, h, rgb} and its BGRA (for the PNG), or null */
async function look() {
  const f = await game.frame(true);
  if (!f || f.err || !f.data) return null;
  const bgra = Buffer.from(f.data, "base64");
  return { w: f.w, h: f.h, rgb: rgbOf(f.w, f.h, bgra), bgra };
}

/** waits for the screen Windows showed as `name`: true once two looks half a second apart match
 * it, after the screen has left `before` (the one before the input: as winscene.py, an input
 * that changed nothing arrives nowhere) */
async function arrive(name, since, before) {
  const want = decodePng(readFileSync(join(recordDir, `${name}.png`)));
  let closest = null, streak = 0, moved = !before;
  while (now() - since < ARRIVE_MAX) {
    if (crashed) return { ok: false, why: "the page crashed" };
    await game.sleep(0.5);
    const f = await look();
    if (!f) { streak = 0; continue; }
    moved ||= !compare(before, f).ok;
    if (!moved) continue;
    const r = compare(want, f);
    if (r.ok) {
      if (++streak >= 2) {
        writeFileSync(`${out}/${name}.png`, png(f.w, f.h, f.bgra));
        return { ok: true };
      }
      continue;
    }
    streak = 0;
    // (the frame nearest Windows' so far: what the game showed instead)
    if (r.mean !== null && (!closest || r.mean < closest.r.mean)) closest = { r, f };
  }
  if (closest) writeFileSync(`${out}/${name}-closest.png`, png(closest.f.w, closest.f.h, closest.f.bgra));
  return { ok: false, why: closest ? `nearest: ${closest.r.why}` : "no frame" };
}

try {
  let since = now(), before = null;
  for (const step of record.steps) {
    if (step.do === "start") {
      await page.goto(url);
      since = now();
      before = null;
    } else if (step.do === "quit") {
      // (the game ends by the inputs before it: play.html keeps its saves, then leaves for the list)
      const t = now();
      while (playing() && !crashed && now() - t < QUIT_MAX) await game.sleep(0.5);
      if (playing()) {
        res.missed = { name: "quit", why: `the game did not end in ${QUIT_MAX} s` };
        break;
      }
    } else if (step.do === "click") {
      before = await look();
      await game.click(step.at[0], step.at[1]);
      since = now();
    } else if (step.do === "key") {
      before = await look();
      await game.key(step.key, { alt: step.alt });
      since = now();
    } else if (step.arrive) {
      const a = await arrive(step.arrive, since, before);
      if (!a.ok) {
        res.missed = { name: step.arrive, why: a.why };
        break;
      }
      res.arrived[step.arrive] = Number((now() - since).toFixed(1));
    } else throw new Error(`a step the run does not know: ${JSON.stringify(step)}`);
    save();
  }
} catch (e) {
  res.error = String(e);
} finally {
  save();
  await context.close().catch(() => {});
  rmSync(profile, { recursive: true, force: true });
}
