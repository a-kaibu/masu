#!/usr/bin/env python3
"""tests/scenes: plans (what parses and what is refused, every plan in the repository), records
(each arrival of a title's record has its picture, the record follows its plan), grading (a run
that reached everything, one that stopped at each stage, one whose shot differs), and winscene's
stillness rule (property, seeded: a fade or typed text is not still, a blinking cursor is)."""
import json, os, random, sys, tempfile, unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(os.path.dirname(HERE), 'corpus'))
import scenes, shots, winscene
from scenes import Arrive, Click, Key, Outcome, PlanError, Quit, Stage, Start

GOOD = '''# a title
stage boot
start
arrive title still=5
stage scene
click 1140 307   # START
arrive notice
key Return
arrive scene
stage reload
key Alt+q
click 10 20
quit
start
arrive title-again
click 1067 372
arrive reload
'''


def pic(r, w=64, h=48):
    """a smooth random picture (a few big blocks of colour)"""
    cols = [bytes(r.randrange(256) for _ in range(3)) for _ in range(12)]
    return w, h, b''.join(cols[(y * 3 // h) * 4 + x * 4 // w] for y in range(h) for x in range(w))


class Plan(unittest.TestCase):
    def test_good(self):
        s = scenes.parse(GOOD)
        self.assertEqual([t.op for t in s], [Start(), Arrive('title', 5.0), Click(1140, 307), Arrive('notice', 2.0), Key('Return', False),
                                             Arrive('scene', 2.0), Key('q', True), Click(10, 20), Quit(), Start(), Arrive('title-again', 2.0),
                                             Click(1067, 372), Arrive('reload', 2.0)])
        self.assertEqual([t.stage for t in s], [Stage.BOOT] * 2 + [Stage.SCENE] * 4 + [Stage.RELOAD] * 7)
        self.assertEqual(s[2].line, 6)

    def test_refused(self):
        bad = {
            # (a number of seconds is what the plan never waits for: arrive instead)
            'a timed wait': GOOD.replace('key Return', 'wait 3'),
            'stages out of order': GOOD.replace('stage scene', 'stage reload', 1),
            'a stage missing': GOOD[:GOOD.index('stage reload')],
            'a stage twice': GOOD.replace('stage reload', 'stage scene'),
            'an unknown stage': GOOD.replace('stage boot', 'stage title'),
            'a stage not ending at an arrival': GOOD.replace('arrive scene\n', ''),
            'the plan not ending at an arrival': GOOD + 'click 1 1\n',
            'no start': GOOD.replace('start\narrive title', 'arrive title'),
            'no quit in reload': GOOD.replace('quit\nstart\n', ''),
            'a start while running': GOOD.replace('click 10 20\nquit\n', 'click 10 20\n'),
            'input after quit': GOOD.replace('quit\nstart\n', 'quit\nclick 1 1\nstart\n'),
            'a name twice': GOOD.replace('arrive notice', 'arrive title'),
            'a bad name': GOOD.replace('arrive notice', 'arrive Notice'),
            'a bad still': GOOD.replace('still=5', 'still=soon'),
            'a bad key': GOOD.replace('key Return', 'key Enter'),
            'a modifier but Alt': GOOD.replace('key Alt+q', 'key Ctrl+q'),
            'negative click': GOOD.replace('click 10 20', 'click -1 20'),
            'a line before the stages': 'start\n' + GOOD,
        }
        for why, text in bad.items():
            with self.subTest(why), self.assertRaises(PlanError): scenes.parse(text)

    def test_the_repositorys_plans(self):
        for d in sorted(os.listdir(HERE)):
            p = os.path.join(HERE, d, 'plan.txt')
            if not os.path.exists(p): continue
            with self.subTest(d):
                steps = scenes.load_plan(p)
                rp = os.path.join(HERE, d, 'record.json')
                if not os.path.exists(rp): continue
                rec = scenes.read_record(os.path.join(HERE, d))
                self.assertIsNone(rec['error'])
                # (the record is the plan's steps, in order, each arrival's picture beside it)
                self.assertEqual([{k: v for k, v in o.items() if k != 'after'} for o in rec['steps']], [scenes.step_json(s) for s in steps])
                for o in rec['steps']:
                    if 'arrive' in o:
                        p = shots.read(os.path.join(HERE, d, o['arrive'] + '.png'))
                        self.assertEqual([2 * p[0], 2 * p[1]], rec['size'])
                        # (a black between two screens is never an arrival: winscene.py)
                        self.assertFalse(shots.blank(*p), o['arrive'])
                self.assertTrue(rec['saves'])


class Grade(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.rec, self.run = os.path.join(self.tmp.name, 'rec'), os.path.join(self.tmp.name, 'run')
        os.makedirs(self.rec); os.makedirs(self.run)
        r = random.Random(7)
        self.steps = [scenes.step_json(s) for s in scenes.parse(GOOD)]
        self.pics = {}
        for o in self.steps:
            if 'arrive' in o:
                self.pics[o['arrive']] = p = pic(r, 128, 96)
                shots.write(os.path.join(self.rec, o['arrive'] + '.png'), *shots.half(*p))
        with open(os.path.join(self.rec, 'record.json'), 'w') as f:
            json.dump({'steps': self.steps, 'size': [128, 96], 'saves': ['savedata/q.sav'], 'error': None}, f)

    def tearDown(self):
        self.tmp.cleanup()

    def masu(self, names, missed=None, wrong=()):
        for n in names:
            p = pic(random.Random(99), 128, 96) if n in wrong else self.pics[n]
            shots.write(os.path.join(self.run, n + '.png'), *p)
        with open(os.path.join(self.run, 'scenes.json'), 'w') as f:
            json.dump({'arrived': {n: 1.0 for n in names}, 'missed': missed}, f)

    def test_everything_reached(self):
        self.masu(list(self.pics))
        g = scenes.grade(self.rec, self.run)
        self.assertEqual({s: o for s, (o, _) in g.items()}, {s: Outcome.REACHED for s in scenes.ORDER})
        self.assertIn('起動 ok', scenes.report('t', g))

    def test_stopped_in_each_stage(self):
        names = list(self.pics)
        # (where the run stopped -> each stage's outcome)
        for upto, want in ((0, [Outcome.STOPPED, Outcome.NOT_RUN, Outcome.NOT_RUN]),
                           (2, [Outcome.REACHED, Outcome.STOPPED, Outcome.NOT_RUN]),
                           (4, [Outcome.REACHED, Outcome.REACHED, Outcome.STOPPED])):
            with self.subTest(upto):
                for f in os.listdir(self.run): os.remove(os.path.join(self.run, f))
                self.masu(names[:upto], missed={'name': names[upto], 'why': 'nearest: 300 of 768 cells differ, mean 40.0'})
                g = scenes.grade(self.rec, self.run)
                self.assertEqual([g[s][0] for s in scenes.ORDER], want)
                self.assertIn(names[upto], g[scenes.ORDER[want.index(Outcome.STOPPED)]][1])
                self.assertIn('nearest', g[scenes.ORDER[want.index(Outcome.STOPPED)]][1])

    def test_a_shot_that_differs(self):
        # (the run said it arrived, the shot says otherwise: the grade goes by the shot)
        self.masu(list(self.pics), wrong={'scene'})
        g = scenes.grade(self.rec, self.run)
        self.assertEqual([g[s][0] for s in scenes.ORDER], [Outcome.REACHED, Outcome.STOPPED, Outcome.NOT_RUN])
        self.assertIn('scene が違う', g[Stage.SCENE][1])

    def test_reached(self):
        names = list(self.pics)
        for upto, want in ((0, 0), (2, 1), (4, 2), (len(names), 3)):
            for f in os.listdir(self.run): os.remove(os.path.join(self.run, f))
            self.masu(names[:upto])
            self.assertEqual(scenes.reached(scenes.grade(self.rec, self.run)), want, upto)

    def test_no_run(self):
        g = scenes.grade(self.rec, self.run)
        self.assertEqual([g[s][0] for s in scenes.ORDER], [Outcome.STOPPED, Outcome.NOT_RUN, Outcome.NOT_RUN])


class Expect(unittest.TestCase):
    def test_read(self):
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, 'e.tsv')
            with open(p, 'w') as f: f.write('id\treached\n# a comment\na\tnone\nb\tboot\nc\treload\n')
            self.assertEqual(scenes.load_expect(p), {'a': 0, 'b': 1, 'c': 3})
            with open(p, 'w') as f: f.write('id\treached\nd\ttitle\n')
            with self.assertRaises(ValueError): scenes.load_expect(p)

    def test_every_recorded_title_has_a_line(self):
        e = scenes.load_expect(os.path.join(HERE, 'expect.tsv'))
        recorded = {d for d in os.listdir(HERE) if os.path.exists(os.path.join(HERE, d, 'record.json'))}
        self.assertEqual(set(e), recorded)


class Still(unittest.TestCase):
    def test_still_rule(self):
        r = random.Random(11)
        for run in range(20):
            a = pic(r, 128, 96)
            # a screen that holds for 3 s with a blinking cursor (a small box) is still for 2 s
            w, h, rgb = a
            blink = bytearray(rgb)
            for y in range(80, 86):
                for x in range(120, 126): blink[3 * (y * w + x):3 * (y * w + x) + 3] = b'\xff\xff\xff'
            frames = [(t / 4, a if t % 2 else (w, h, bytes(blink))) for t in range(13)]
            self.assertTrue(winscene.still_since(frames, 3.0, 2.0), run)
            # not for longer than it has been seen
            self.assertFalse(winscene.still_since(frames, 3.0, 3.5), run)
            # a fade: each frame darker than the one before
            fade = [(t / 4, (w, h, bytes(v * (12 - t) // 12 for v in rgb))) for t in range(13)]
            self.assertFalse(winscene.still_since(fade, 3.0, 2.0), run)
            # text being typed: a new line of white every half second in the lower third
            typed, cur = [], bytearray(rgb)
            for t in range(13):
                if t % 2 == 0:
                    y = 64 + t * 2
                    for x in range(8, 120): cur[3 * (y * w + x):3 * (y * w + x) + 3] = b'\xff\xff\xff'
                    for x in range(8, 120): cur[3 * ((y + 1) * w + x):3 * ((y + 1) * w + x) + 3] = b'\xff\xff\xff'
                typed.append((t / 4, (w, h, bytes(cur))))
            self.assertFalse(winscene.still_since(typed, 3.0, 2.0), run)
        self.assertFalse(winscene.still_since([], 3.0, 2.0))


if __name__ == '__main__':
    unittest.main()
