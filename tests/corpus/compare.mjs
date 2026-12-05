// tests/corpus/shots.py's compare in the page's runs (tests/scenes.mjs: whether the game has
// reached the screen Windows showed): the same cell grid, the same tolerances, the same numbers
// (shots_test.py checks both on random pictures, under node). Pictures are {w, h, rgb}: rgb is
// w*h*3 bytes, rows top down.
export const CELLS_X = 32, CELLS_Y = 24, CELL_TOL = 24, MEAN_TOL = 6.0, BAD_MAX = 0.04;

/** the picture as CELLS_Y rows of CELLS_X [r, g, b] area averages (shots.py cells) */
export function cells({ w, h, rgb }, nx = CELLS_X, ny = CELLS_Y) {
  if (w < nx || h < ny) throw new Error(`picture ${w}x${h} is smaller than the grid`);
  const step = w * h > 400 * 300 ? 2 : 1;
  const s = w * 3;
  const xs = Array.from({ length: nx + 1 }, (_, x) => Math.floor((x * w) / nx));
  const out = [];
  for (let cy = 0; cy < ny; cy++) {
    const y0 = Math.floor((cy * h) / ny), y1 = Math.floor(((cy + 1) * h) / ny);
    const acc = Array.from({ length: nx }, () => [0, 0, 0]);
    const n = new Array(nx).fill(0);
    for (let y = y0; y < y1; y += step) {
      const row = y * s;
      for (let cx = 0; cx < nx; cx++) {
        const x0 = xs[cx], x1 = xs[cx + 1], a = acc[cx];
        for (let c = 0; c < 3; c++)
          for (let i = row + 3 * x0 + c; i < row + 3 * x1; i += 3 * step) a[c] += rgb[i];
        n[cx] += Math.floor((x1 - x0 + step - 1) / step);
      }
    }
    out.push(acc.map((a, cx) => a.map((v) => v / n[cx])));
  }
  return out;
}

const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;

/** want, got: {w, h, rgb}; want may be the halved golden. -> {ok, why, mean, bad} (shots.py compare) */
export function compare(want, got) {
  const [ww, wh, gw, gh] = [want.w, want.h, got.w, got.h];
  // (same aspect, within a pixel of the halving)
  if (Math.abs(ww * gh - wh * gw) > Math.max(ww, gw) + Math.max(wh, gh) || !(ww && wh && gw && gh))
    return { ok: false, why: `size ${gw}x${gh}, Windows ${ww}x${wh}`, mean: null, bad: null };
  const a = cells(want), b = cells(got);
  let tot = 0, bad = 0;
  for (let y = 0; y < CELLS_Y; y++)
    for (let x = 0; x < CELLS_X; x++) {
      const d = [0, 1, 2].map((c) => Math.abs(a[y][x][c] - b[y][x][c]));
      tot += (d[0] + d[1] + d[2]) / 3;
      if (Math.max(...d) > CELL_TOL) bad++;
    }
  const mean = tot / (CELLS_X * CELLS_Y), frac = bad / (CELLS_X * CELLS_Y);
  const ok = mean < MEAN_TOL && frac <= BAD_MAX;
  const why = ok ? "" : `${bad} of ${CELLS_X * CELLS_Y} cells differ, mean ${mean.toFixed(1)}`;
  return { ok, why, mean: round(mean, 2), bad: round(frac, 4) };
}
