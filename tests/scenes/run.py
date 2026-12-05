#!/usr/bin/env python3
"""Scene runs of masu: each title with a Windows record (tests/scenes/<id>/record.json) played in
masu (tests/scenes.mjs) and graded stage by stage (scenes.py check).

  tests/scenes/run.py DIST FONTS OUT [ID ...]

DIST: an unpacked release (masu, web/), FONTS: sake's C:\\windows\\Fonts, as tests/corpus/ci.sh
takes them. Each title is downloaded and packed as the corpus does (tests/corpus-prep.sh, its
titles.tsv row), served by its own `masu serve` and played; OUT/<id>/ gets the run (scenes.json,
the shots) and OUT/report.txt one line per title. Exit 1 when a stage of a title was not reached.
env: WORK (default $RUNNER_TEMP or /tmp: downloads, stores), PORT (8300), MIRROR / MIRROR_ONLY
as corpus-prep.sh, PLAYWRIGHT.
"""
import csv, os, shutil, socket, subprocess, sys, time, urllib.parse

HERE = os.path.dirname(os.path.abspath(__file__))
TESTS = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import scenes


def titles():
    """the titles that have a record, in name order"""
    return sorted(d for d in os.listdir(HERE) if os.path.exists(os.path.join(HERE, d, 'record.json')))


def row(tid):
    with open(os.path.join(TESTS, 'corpus', 'titles.tsv'), encoding='utf-8') as f:
        for r in csv.DictReader(f, delimiter='\t'):
            if r['id'] == tid: return r
    raise SystemExit(f'{tid} is not in tests/corpus/titles.tsv')


def page_url(port, exe, args):
    """play.html for the game at exe (inside the tree "g", mounted at Z:\\masu\\game), started at
    once without the page's own controls, as tests/corpus-run.py starts it"""
    qs = 'autostart&headless&load&mount=/masu/game=g&run=' + urllib.parse.quote('Z:\\masu\\game\\' + exe.replace('/', '\\'))
    if args: qs += '&cmdline=' + urllib.parse.quote(args)
    # (the screen of Windows' records: 1920x1080, the game's window inside it)
    return f'http://127.0.0.1:{port}/play.html?{qs}&env=MASU_SCREEN%3D1920x1080'


def wait_port(p):
    for _ in range(300):
        try:
            socket.create_connection(('127.0.0.1', p), 0.2).close()
            return True
        except OSError:
            time.sleep(0.2)
    return False


def main(dist, fonts, out, ids):
    dist, fonts, out = (os.path.abspath(p) for p in (dist, fonts, out))
    work = os.environ.get('WORK') or os.path.join(os.environ.get('RUNNER_TEMP', '/tmp'), 'scenes')
    port = int(os.environ.get('PORT', 8300))
    base = os.path.join(work, 'base-store')
    os.makedirs(out, exist_ok=True)
    if not os.path.isdir(base):
        subprocess.run([f'{dist}/masu', '--store', base + '.part', 'prefix', fonts], check=True, stdout=subprocess.DEVNULL)
        os.rename(base + '.part', base)
    env = dict(os.environ, TRIALS=f'{work}/trials', BASE_STORE=base, SAKE_FONTS=fonts)
    expect = scenes.load_expect(os.path.join(HERE, 'expect.tsv'))
    lines, failed = [], False
    for tid in ids or titles():
        r, od = row(tid), os.path.join(out, tid)
        store = f'{work}/stores/{tid}'
        shutil.rmtree(od, ignore_errors=True)
        os.makedirs(od)
        bucket = store + '.bucket'
        if not os.path.exists(f'{store}/exe.txt'):
            shutil.rmtree(bucket, ignore_errors=True)
            p = subprocess.run(['bash', f'{TESTS}/corpus-prep.sh', tid, r['url'], r['exe_rel'], store], env=env, capture_output=True, text=True)
            if p.returncode:
                lines.append(f'{tid}  準備に失敗: {p.stderr.strip()[-300:]}')
                failed = True
                continue
            with open(f'{store}/exe.txt', 'w') as f: f.write(p.stdout.strip().splitlines()[-1] + '\n')
        exe = open(f'{store}/exe.txt').read().strip()
        jit = f'{work}/jit/{tid}'
        os.makedirs(jit, exist_ok=True)
        srv = subprocess.Popen([f'{dist}/masu', 'serve', '--foreground', '--web', f'{dist}/web', '--store', store, '--jit', jit,
                                '--listen', f'127.0.0.1:{port}', '--no-prerun',
                                # (the stand-in bucket goes with the store: its key opens the chunks
                                # the store put there; tests/corpus-run.py)
                                '--dev-bucket', bucket,
                                '--game-listen', f'127.0.0.1:{port + 1000}'],
                               stdout=open(f'{od}/server.log', 'w'), stderr=subprocess.STDOUT)
        try:
            if not wait_port(port): raise SystemExit(f'{tid}: masu serve did not listen')
            subprocess.run(['node', f'{TESTS}/scenes.mjs', page_url(port, exe, r.get('args') or ''), os.path.join(HERE, tid), od],
                           env=env, stdout=open(f'{od}/run.log', 'w'), stderr=subprocess.STDOUT, timeout=1800)
        except subprocess.TimeoutExpired:
            open(f'{od}/run.log', 'a').write('TIMEOUT\n')
        finally:
            srv.terminate()
            srv.wait()
            shutil.rmtree(jit, ignore_errors=True)
        g = scenes.grade(os.path.join(HERE, tid), od)
        got, want = scenes.reached(g), expect.get(tid)
        line = scenes.report(tid, g)
        if want is None:
            failed, line = True, line + '  (expect.tsv has no line for it)'
        elif got < want:
            failed, line = True, line + f'  (後退: {scenes.ORDER[want - 1].label()}まで行けていた)'
        elif got > want:
            line += f'  (前進: expect.tsv を {scenes.ORDER[got - 1].value} に)'
        lines.append(line)
    text = '\n'.join(lines) + '\n'
    open(os.path.join(out, 'report.txt'), 'w', encoding='utf-8').write(text)
    print(text, end='')
    return 1 if failed else 0


if __name__ == '__main__':
    if len(sys.argv) < 4: sys.exit(__doc__)
    sys.exit(main(sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4:]))
