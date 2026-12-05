// What a run in headless Chromium does to a game on play.html: reads the game window's client
// area as the page shows it (sake's frames, or a web game's iframe), writes it as PNG, and sends
// the game the mouse and the keyboard. tests/corpus.mjs (the corpus) and tests/scenes.mjs (the
// scene runs) both drive the page through it.
import { screenSig } from "./sig.mjs";
export { png } from "./png.mjs";

/** w*h BGRA pixels as tightly packed RGB (what tests/corpus/compare.mjs and shots.py take) */
export function rgbOf(w, h, bgra) {
  const out = Buffer.alloc(w * h * 3);
  for (let i = 0, o = 0; i < w * h * 4; i += 4, o += 3) {
    out[o] = bgra[i + 2]; out[o + 1] = bgra[i + 1]; out[o + 2] = bgra[i];
  }
  return out;
}

const WEB_KEYS = { 0x0d: "Enter", 0x20: " ", 0x1b: "Escape", 0x28: "ArrowDown", 0x26: "ArrowUp", 0x11: "Control" };
/** key names steps use: [virtual key, scan code] */
/** Alt (VK_MENU and its scan code) */
const ALT = 0x12 | (56 << 16);
export const VK = { Return: [0x0d, 28], Space: [0x20, 57], Escape: [0x1b, 1], Down: [0x28, 0], Up: [0x26, 0], Ctrl: [0x11, 29], z: [0x5a, 44] };

/**
 * The game of `page`: frame(full) reads it ({w, h, view, colors, hash, sig, d3d, busy}, and with
 * `full` data: BGRA as base64), click/key/move send it input in client pixels (below 1: a
 * fraction of the client size), sleep(s) waits on the page's clock.
 */
export function driver(page) {
  let web = false;
  // the client area's place on sake's screen, from the last frame read
  let view = [0, 0, 640, 480];
  const isWeb = () => page.$("#frame").then((e) => !!e, () => false);
  // a web game (NW.js: web/src/html.ts) runs in an iframe, without sake: shots of the page, and
  // Playwright's mouse and keyboard
  async function webFrame(full) {
    const b64 = (await page.screenshot().catch(() => null))?.toString("base64");
    if (!b64) return null;
    return page.evaluate(async ([b64, full, sigSrc]) => {
      const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
      const c = new OffscreenCanvas(img.width, img.height).getContext("2d");
      c.drawImage(img, 0, 0);
      const d = c.getImageData(0, 0, img.width, img.height).data;
      const [ow, oh] = [img.width, img.height];
      const colors = new Set();
      for (let i = Math.floor(oh / 3) * ow * 4; i < Math.floor((2 * oh) / 3) * ow * 4; i += 4 * 97)
        colors.add(d[i] | (d[i + 1] << 8) | (d[i + 2] << 16));
      let hsh = 0;
      for (let i = 0; i < d.length; i += 4093) hsh = (hsh * 31 + d[i]) | 0;
      const sig = new Function(`return ${sigSrc}`)()(ow, oh, d, 4, false);
      const r = { w: ow, h: oh, view: [0, 0, ow, oh], colors: colors.size, hash: hsh, sig, d3d: false, busy: 0 };
      if (full) {
        // (BGRA, as sake's shots)
        for (let i = 0; i < d.length; i += 4) [d[i], d[i + 2]] = [d[i + 2], d[i]];
        let s = "";
        for (let i = 0; i < d.length; i += 0x8000) s += String.fromCharCode(...d.subarray(i, i + 0x8000));
        r.data = btoa(s);
      }
      return r;
    }, [b64, full, screenSig.toString()]).catch((e) => ({ err: String(e) }));
  }
  // the game window's client area as the page shows it (+ Direct3D overlay); with full=false only stats
  async function frame(full) {
    const f = web || (web = await isWeb()) ? await webFrame(full) : await sakeFrame(full);
    if (f?.view) view = f.view;
    return f;
  }
  function sakeFrame(full) {
    return page.evaluate(async ([full, sigSrc]) => {
      const m = window.vnvmSake;
      if (!m || !m._vnhost_render_shot) return null;
      // what the page shows (the game window's client area, Direct3D frames included), at the
      // screen's pixels: crates/kura/src/render
      const p = m._malloc(40) >>> 0;
      const first = m._vnhost_render_shot(p);
      for (let k = 0; k < 100 && m._vnhost_render_shot(p) === first; k++) await new Promise((r) => setTimeout(r, 20));
      const [ptr, ow, oh] = Array.from(new Uint32Array(m.wasmMemory.buffer, p, 3));
      m._vnhost_display_view(p);
      const v = Array.from(new Int32Array(m.wasmMemory.buffer, p, 4));
      m._vnhost_render_info(p);
      const o = new Uint32Array(m.wasmMemory.buffer, p, 8)[4] > 0;
      m._free(p);
      if (!ptr || !ow || !oh) return null;
      const outp = new Uint8Array(m.wasmMemory.buffer, ptr, ow * oh * 4).slice();
      const colors = new Set();
      // ~3000 samples of the middle third, whatever the window size
      const step = Math.max(1, Math.floor((ow * oh) / 3 / 3000)) * 4 + 4;
      for (let i = Math.floor(oh / 3) * ow * 4; i < Math.floor((2 * oh) / 3) * ow * 4; i += step)
        colors.add(outp[i] | (outp[i + 1] << 8) | (outp[i + 2] << 16));
      // a grey picture has at most 256 colours: count it by its greys (KAG3's demo)
      let greys = 0;
      for (const c of colors) if (Math.abs((c & 255) - ((c >> 8) & 255)) < 3 && Math.abs((c & 255) - (c >> 16)) < 3) greys++;
      const ncolors = greys > 100 ? Math.max(colors.size, 301) : colors.size;
      let hsh = 0;
      for (let i = 0; i < outp.length; i += 4093) hsh = (hsh * 31 + outp[i]) | 0;
      // (which screen: tests/corpus/sig.mjs, as winplay.py's)
      const sig = new Function(`return ${sigSrc}`)()(ow, oh, outp, 4, true);
      const r = { w: ow, h: oh, view: v, colors: ncolors, hash: hsh, sig, d3d: !!o, busy: m._vnhost_load_busy?.() ?? 0 };
      if (full) {
        let s = "";
        for (let i = 0; i < outp.length; i += 0x8000) s += String.fromCharCode(...outp.subarray(i, i + 0x8000));
        r.data = btoa(s);
      }
      return r;
    }, [full, screenSig.toString()]).catch((e) => ({ err: String(e) }));
  }
  const sleep = (s) => page.waitForTimeout(s * 1000);
  async function input(kind, x, y, d) {
    if (web) {
      const k = WEB_KEYS[d & 0xffff] ?? String.fromCharCode(d & 0xffff).toLowerCase();
      if (kind === 1) await page.mouse.move(x, y);
      else if (kind === 2) await page.mouse.down();
      else if (kind === 3) await page.mouse.up();
      else if (kind === 5) await page.keyboard.down(k);
      else if (kind === 6) await page.keyboard.up(k);
      return;
    }
    await page.evaluate(([k, x, y, d]) => window.vnvmSake?._vnhost_input_push(k, x, y, d), [kind, x, y, d]).catch(() => {});
  }
  // x, y in client pixels, or below 1: a fraction of the client size (dialogs whose size varies,
  // games whose window follows the screen's: CatSystem2, PONScripter on the 1920x1080 screen)
  function at(x, y) {
    if (x < 1) x = Math.round(x * (view[2] - view[0]));
    if (y < 1) y = Math.round(y * (view[3] - view[1]));
    return [view[0] + x, view[1] + y];
  }
  async function click(x, y) {
    const [X, Y] = at(x, y);
    // (held 0.1 s like a finger: games polling the button state at a few frames a second miss
    // an instant press)
    await input(1, X, Y, 0); await input(2, X, Y, 0); await sleep(0.1); await input(3, X, Y, 0);
  }
  async function move(x, y) {
    await input(1, ...at(x, y), 0);
  }
  // (alt: with Alt held, a menu bar's command: Alt+q)
  async function key(name, { alt = false } = {}) {
    const [vk, sc] = VK[name] ?? [name.toUpperCase().charCodeAt(0), 0];
    if (alt) await input(5, 0, 0, ALT);
    await input(5, 0, 0, vk | (sc << 16)); await sleep(0.05); await input(6, 0, 0, vk | (sc << 16));
    if (alt) await input(6, 0, 0, ALT);
  }
  return {
    frame,
    click,
    move,
    key,
    sleep,
    view: () => view,
    setView: (v) => { view = v; },
  };
}
