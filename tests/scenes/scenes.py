#!/usr/bin/env python3
"""Scene runs: one trial game played through its scenes, each judged on its own against what real
Windows showed at the same scene. Standard library only (it runs on the Windows PC too).

A title's plan (tests/scenes/<id>/plan.txt) says what the player does, and where the game must
get to between the inputs. Its stages, in this order, each judged by itself:

  boot     the game starts and reaches its title screen
  scene    from the title to the first scene the player can act in, Japanese text on screen
  reload   a save made there, the game quit and started again, and that save loaded

so a run says how far the game could be played and where it broke. Nothing waits for a number
of seconds: each `arrive` waits for the game to get to a screen, and the inputs after it go once
it has.

Plan lines (`#` starts a comment):

  stage boot|scene|reload   the stage the lines below belong to (the three, in that order)
  start                     the game starts (stage boot's first line; again after `quit`)
  quit                      the inputs before it end the game: it is waited for to end
  click X Y                 a left click at client pixel X, Y
  key [Alt+]NAME            a key press (Return, Space, Escape, Up, Down, or a letter or digit);
                            Alt+: with Alt held (a menu bar's command: Alt+q)
  arrive NAME [still=S]     the game gets to a screen, named NAME. Windows: the first screen
                            that differs from the one before the last input and then holds
                            still for S seconds (default 2: a menu fading in, text being typed),
                            never a screen of one colour (a black between two screens);
                            the game in masu: the screen that matches Windows' NAME.png
                            (tests/corpus/shots.py compare: a small difference in colours is
                            let through)

tests/scenes/winscene.py plays the plan on Windows and writes the record (record.json: the
inputs and the screens, NAME.png halved, where they came) that tests/scenes.mjs plays in masu;
`check` grades masu's run against it.

  scenes.py check RECORD_DIR RUN_DIR     prints each stage's outcome, exit 1 when one failed
"""
import enum, json, os, re, sys
from dataclasses import dataclass

sys.path.insert(0, os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'corpus'))
import shots


class Stage(enum.Enum):
    BOOT = 'boot'
    SCENE = 'scene'
    RELOAD = 'reload'

    def label(self):
        match self:
            case Stage.BOOT: return '起動'
            case Stage.SCENE: return '最初のシーン'
            case Stage.RELOAD: return '再起動してロード'


ORDER = (Stage.BOOT, Stage.SCENE, Stage.RELOAD)
KEYS = ('Return', 'Space', 'Escape', 'Up', 'Down')
NAME_RE = re.compile(r'^[a-z0-9][a-z0-9-]*$')
DEFAULT_STILL = 2.0


@dataclass(frozen=True)
class Start: pass


@dataclass(frozen=True)
class Quit: pass


@dataclass(frozen=True)
class Click:
    x: int
    y: int


@dataclass(frozen=True)
class Key:
    name: str
    alt: bool


@dataclass(frozen=True)
class Arrive:
    name: str
    still: float


Op = Start | Quit | Click | Key | Arrive


@dataclass(frozen=True)
class Step:
    stage: Stage
    op: Op
    line: int


class PlanError(ValueError):
    pass


def _op(words, n):
    match words:
        case ['start']: return Start()
        case ['quit']: return Quit()
        case ['click', x, y] if x.isdigit() and y.isdigit(): return Click(int(x), int(y))
        case ['key', k] if (m := re.fullmatch(r'(Alt\+)?([a-z0-9]|' + '|'.join(KEYS) + ')', k)): return Key(m.group(2), bool(m.group(1)))
        case ['arrive', name, *rest] if NAME_RE.match(name) and len(rest) <= 1:
            still = DEFAULT_STILL
            if rest:
                m = re.fullmatch(r'still=(\d+(?:\.\d+)?)', rest[0])
                if not m: raise PlanError(f'line {n}: arrive takes still=SECONDS, not {rest[0]!r}')
                still = float(m.group(1))
            return Arrive(name, still)
        case _: raise PlanError(f'line {n}: not a plan line: {" ".join(words)!r}')


def parse(text):
    """plan text -> [Step]; PlanError when it does not hold to the rules above: the stages in
    order, each ending at an arrival, `start` first and after each `quit`, names used once"""
    steps, stage, names = [], None, set()
    for n, raw in enumerate(text.splitlines(), 1):
        words = raw.split('#', 1)[0].split()
        if not words: continue
        if words[0] == 'stage':
            want = ORDER[ORDER.index(stage) + 1] if stage in ORDER[:-1] else ORDER[0] if stage is None else None
            if len(words) != 2 or want is None or words[1] != want.value:
                raise PlanError(f'line {n}: the stages are {", ".join(s.value for s in ORDER)}, in that order')
            if stage is not None and not (steps and isinstance(steps[-1].op, Arrive)):
                raise PlanError(f'line {n}: stage {stage.value} does not end at an arrival')
            stage = want
            continue
        if stage is None: raise PlanError(f'line {n}: before `stage boot`')
        op = _op(words, n)
        if isinstance(op, Arrive):
            if op.name in names: raise PlanError(f'line {n}: {op.name} arrives twice')
            names.add(op.name)
        steps.append(Step(stage, op, n))
    if [s for s in ORDER if any(t.stage == s for t in steps)] != list(ORDER):
        raise PlanError('the plan needs all three stages: ' + ', '.join(s.value for s in ORDER))
    if not isinstance(steps[-1].op, Arrive): raise PlanError('stage reload does not end at an arrival')
    if not isinstance(steps[0].op, Start): raise PlanError('stage boot starts with `start`')
    running = False
    for s in steps:
        if isinstance(s.op, Start):
            if running: raise PlanError(f'line {s.line}: `start` while the game runs (`quit` first)')
            running = True
        elif isinstance(s.op, Quit):
            if not running: raise PlanError(f'line {s.line}: `quit` while no game runs')
            running = False
        elif not running:
            raise PlanError(f'line {s.line}: an input or arrival while no game runs')
    if not any(isinstance(s.op, Quit) for s in steps if s.stage == Stage.RELOAD):
        raise PlanError('stage reload quits the game and starts it again')
    return steps


def load_plan(path):
    with open(path, encoding='utf-8') as f: return parse(f.read())


# ---- the record: what Windows did and showed (record.json beside the halved shots) ----

def step_json(s):
    o = {'stage': s.stage.value}
    match s.op:
        case Start(): o['do'] = 'start'
        case Quit(): o['do'] = 'quit'
        case Click(x, y): o |= {'do': 'click', 'at': [x, y]}
        case Key(k, alt): o |= {'do': 'key', 'key': k, 'alt': alt}
        case Arrive(name, still): o |= {'arrive': name, 'still': still}
    return o


def read_record(d):
    with open(os.path.join(d, 'record.json'), encoding='utf-8') as f: return json.load(f)


# ---- grading masu's run (RUN_DIR/scenes.json + its NAME.png) against the record ----

class Outcome(enum.Enum):
    REACHED = 'reached'
    STOPPED = 'stopped'
    NOT_RUN = 'not run'


def grade(record_dir, run_dir):
    """{stage: (Outcome, why)}: a stage is reached when masu got to each of its screens and its
    shot matches Windows' (shots.compare, again here: the run's own check is the page's port of
    it); stopped at the first screen it did not get to or that differs; the stages after a
    stopped one were not run"""
    rec = read_record(record_dir)
    try:
        with open(os.path.join(run_dir, 'scenes.json'), encoding='utf-8') as f: run = json.load(f)
    except (OSError, ValueError) as e:
        run = {'arrived': {}, 'error': f'no scenes.json: {e}'}
    arrived = run.get('arrived', {})
    out, broken = {}, False
    for stage in ORDER:
        if broken:
            out[stage] = (Outcome.NOT_RUN, 'a stage before it stopped')
            continue
        why = ''
        for st in rec['steps']:
            if st['stage'] != stage.value or 'arrive' not in st: continue
            name = st['arrive']
            got = os.path.join(run_dir, name + '.png')
            if name not in arrived or not os.path.exists(got):
                missed = run.get('missed') or {}
                said = missed.get('why') if missed.get('name') == name else f'{missed.get("name")}: {missed.get("why")}' if missed else run.get('error')
                why = f'{name} に着かない' + (f' ({said})' if said else '')
                break
            r = shots.compare(shots.read(os.path.join(record_dir, name + '.png')), shots.read(got))
            if not r['ok']:
                why = f'{name} が違う ({r["why"]})'
                break
        if why:
            broken = True
            out[stage] = (Outcome.STOPPED, why)
        else:
            out[stage] = (Outcome.REACHED, '')
    return out


def reached(graded):
    """how many stages in a row from boot were reached (0..3)"""
    n = 0
    for stage in ORDER:
        if graded[stage][0] != Outcome.REACHED: break
        n += 1
    return n


def load_expect(path):
    """tests/scenes/expect.tsv: {id: the last stage masu reaches now, or 'none'} (a run below it
    is a regression; above it, the line goes up)"""
    out = {}
    with open(path, encoding='utf-8') as f:
        for n, line in enumerate(f, 1):
            if n == 1 or not line.strip() or line.startswith('#'): continue
            tid, stage = line.rstrip('\n').split('\t')
            if stage != 'none' and stage not in [s.value for s in ORDER]:
                raise ValueError(f'{path}:{n}: {stage!r} is not none or a stage')
            out[tid] = 0 if stage == 'none' else [s.value for s in ORDER].index(stage) + 1
    return out


def report(tid, graded):
    parts = []
    for stage in ORDER:
        o, why = graded[stage]
        mark = {Outcome.REACHED: 'ok', Outcome.STOPPED: 'NG', Outcome.NOT_RUN: '--'}[o]
        parts.append(f'{stage.label()} {mark}' + (f': {why}' if why else ''))
    return f'{tid}  ' + '  '.join(parts)


if __name__ == '__main__':
    a = sys.argv[1:]
    if a[:1] == ['check'] and len(a) == 3:
        g = grade(a[1], a[2])
        print(report(os.path.basename(os.path.normpath(a[1])), g))
        sys.exit(0 if all(o == Outcome.REACHED for o, _ in g.values()) else 1)
    if a[:1] == ['plan'] and len(a) == 2:
        for s in load_plan(a[1]): print(json.dumps(step_json(s), ensure_ascii=False))
        sys.exit(0)
    sys.exit(__doc__)
