#!/usr/bin/env python3
"""A title's plan (tests/scenes/scenes.py) played on real Windows: the record masu's scene runs
are judged against. Standard library only (ctypes; tests/corpus/winplay.py's window, screen and
input helpers).

  python winscene.py record GAME EXE PLAN OUT

GAME is the trial's download (a .zip: unpacked as tests/corpus-prep.sh unpacks it for masu, so
both start from the same files) or an unpacked tree, EXE the game inside it (titles.tsv's
exe_rel). It is unpacked (copied) to a folder of its own under %TEMP% for the run and removed after:
the game's saves land in that copy, never in GAME_DIR, and no save of an earlier run is there to
be loaded. A game that saved somewhere else (the profile's AppData, the registry) would load an
earlier run's save the next time: the record refuses a plan whose `quit` leaves no file written
in the copy.

OUT gets record.json (the plan's steps, each arrival with the seconds it took after the input
before it, the size, the files the game wrote) and NAME.png for each arrival, halved (as
tests/corpus/golden: shots.py half). env: ARGS (the command line after the program),
ARRIVE_MAX (60: seconds an arrival may take), QUIT_MAX (30), POLL (0.25: seconds between looks).
"""
import json, os, shutil, subprocess, sys, tempfile, time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(os.path.dirname(HERE), 'corpus'))
import scenes, shots, winplay
from scenes import Arrive, Click, Key, Quit, Start

VK_MENU = 0x12  # (Alt)


def still_since(frames, now, still):
    """whether the frames (time, picture) of the last `still` seconds are all the same screen as
    the newest (shots.compare: a blinking cursor or a sparkle moves a few cells, a fade or text
    still being typed moves many)"""
    if not frames or now - frames[0][0] < still: return False
    newest = frames[-1][1]
    return all(shots.compare(f, newest)['ok'] for t, f in frames if now - t <= still)


class Game:
    """the game's processes, started from the copy: its window, screen and input"""

    def __init__(self, exe):
        self.exe, self.dir = exe, os.path.dirname(exe)
        self.proc, self.win = None, None

    def start(self):
        self.proc = subprocess.Popen(f'"{self.exe}" {os.environ.get("ARGS", "")}'.strip(), cwd=self.dir)

    def pids(self):
        return winplay.pids_under(self.dir) | ({self.proc.pid} if self.proc and self.proc.poll() is None else set())

    def alive(self):
        return bool(self.pids())

    def frame(self):
        g = winplay.game_window(self.pids())
        if not g: return None
        self.win = g
        winplay.front(g[0])
        return winplay.grab(g[1])

    def click(self, x, y):
        if not self.frame(): raise RuntimeError('no game window to click')
        sx, sy, _, _ = self.win[1]
        winplay.u32.SetCursorPos(sx + x, sy + y)
        winplay.mouse(0x2); time.sleep(0.1); winplay.mouse(0x4)

    def key(self, name, alt):
        if self.frame(): winplay.front(self.win[0])
        vk = winplay.VK.get(name, ord(name[0].upper()))
        if alt: winplay.key_event(VK_MENU, False)
        winplay.key_event(vk, False); time.sleep(0.05); winplay.key_event(vk, True)
        if alt: winplay.key_event(VK_MENU, True)

    def kill(self):
        for pid in self.pids():
            subprocess.run(['taskkill', '/F', '/T', '/PID', str(pid)], capture_output=True)


def files(d):
    """{relative path: (size, mtime)} of every file under d"""
    out = {}
    for root, _, names in os.walk(d):
        for n in names:
            p = os.path.join(root, n)
            st = os.stat(p)
            out[os.path.relpath(p, d).replace(os.sep, '/')] = (st.st_size, st.st_mtime_ns)
    return out


def record(game_dir, exe_rel, plan_path, out):
    steps = scenes.load_plan(plan_path)
    arrive_max, quit_max = float(os.environ.get('ARRIVE_MAX', 60)), float(os.environ.get('QUIT_MAX', 30))
    poll = float(os.environ.get('POLL', 0.25))
    os.makedirs(out, exist_ok=True)
    work = tempfile.mkdtemp(prefix='masu-scene-')
    copy = os.path.join(work, 'game')
    if game_dir.lower().endswith('.zip'):
        # (the trial's download itself: unpacked afresh, as tests/corpus-prep.sh unpacks it for masu)
        subprocess.run([sys.executable, '-I', os.path.join(os.path.dirname(HERE), 'unzip-cp932.py'), game_dir, copy], check=True)
    else:
        shutil.copytree(game_dir, copy)
    exe = os.path.join(copy, *exe_rel.split('/'))
    rec = {'exe': exe_rel, 'windows': True, 'steps': [], 'size': None, 'saves': [], 'error': None}
    try:
        rec['manifests'] = winplay.give_codepage(exe)
        before_files = files(copy)
        game = Game(exe)
        # (the screen before the last input: an arrival is a screen that differs from it)
        before, t_input = None, time.time()
        for s in steps:
            o = scenes.step_json(s)
            match s.op:
                case Start():
                    game.start()
                    before, t_input = None, time.time()
                case Quit():
                    t = time.time()
                    while game.alive() and time.time() - t < quit_max: time.sleep(poll)
                    if game.alive():
                        raise RuntimeError(f'line {s.line}: the game did not end in {quit_max:.0f} s after the inputs before `quit`')
                    o['after'] = round(time.time() - t, 2)
                    written = sorted(p for p, v in files(copy).items() if before_files.get(p) != v and not p.endswith('.manifest'))
                    if not written:
                        raise RuntimeError(f'line {s.line}: the game wrote no file in its folder before it ended: its saves went somewhere the run cannot keep apart')
                    rec['saves'] = written
                case Click(x, y):
                    before, t_input = game.frame(), time.time()
                    game.click(x, y)
                case Key(k, alt):
                    before, t_input = game.frame(), time.time()
                    game.key(k, alt)
                case Arrive(name, still):
                    frames, moved, last = [], before is None, None
                    while True:
                        if time.time() - t_input > arrive_max:
                            if last: shots.write(os.path.join(out, name + '-last.png'), *last)
                            raise RuntimeError(f'line {s.line}: no still screen for {name} in {arrive_max:.0f} s' + ('' if moved else ' (the screen never changed after the input)'))
                        time.sleep(poll)
                        f = game.frame()
                        if not f:
                            if not game.alive(): raise RuntimeError(f'line {s.line}: the game ended before {name}')
                            continue
                        now, last = time.time(), f
                        moved = moved or not shots.compare(before, f)['ok']
                        # (a screen of one colour is a fade between two screens, never the one
                        # arrived at: START's black that held 2 s before the notice was typed)
                        if not moved or shots.blank(*f):
                            frames = []
                            continue
                        frames = [(t, g) for t, g in frames if now - t <= still + 1] + [(now, f)]
                        if still_since(frames, now, still): break
                    w, h, rgb = frames[-1][1]
                    rec['size'] = rec['size'] or [w, h]
                    if [w, h] != rec['size']:
                        raise RuntimeError(f'line {s.line}: {name} is {w}x{h}, the game was {rec["size"][0]}x{rec["size"][1]}')
                    shots.write(os.path.join(out, name + '.png'), *shots.half(w, h, rgb))
                    o['after'] = round(time.time() - t_input, 2)
                    dl = winplay.dialogs(game.pids())
                    if dl: raise RuntimeError(f'line {s.line}: a dialog box over {name}: {dl}')
            rec['steps'].append(o)
            print(json.dumps(o, ensure_ascii=False), flush=True)
    except Exception as e:
        rec['error'] = f'{type(e).__name__}: {e}'
    finally:
        Game(exe).kill()
        with open(os.path.join(out, 'record.json'), 'w', encoding='utf-8') as f:
            json.dump(rec, f, ensure_ascii=False, indent=1)
        shutil.rmtree(work, ignore_errors=True)
    return rec


if __name__ == '__main__':
    a = sys.argv[1:]
    if a[:1] == ['record'] and len(a) == 5:
        r = record(*a[1:])
        print('error:', r['error']) if r['error'] else print('recorded', len(r['steps']), 'steps; saves', r['saves'])
        sys.exit(1 if r['error'] else 0)
    sys.exit(__doc__)
