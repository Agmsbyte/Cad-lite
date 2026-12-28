import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import type { Projection, Shape } from '../src/document/types';
import type { Curve } from '../src/geometry/curves';
import { I3, type Mat3D, type Vec3, shift3 } from '../src/geometry/mat3d';
import { runJob } from '../src/kernel/ops';
import type { HoleSpec, Job, JobResult, Placed } from '../src/kernel/protocol';
import { COMMANDS } from '../src/commands';
import { Drawing } from '../src/document/document';
import { addLayout } from '../src/document/layout';
import type { ViewEnt } from '../src/document/types';
import { v } from '../src/geometry/vec';
import { CommandManager, Selection } from '../src/interaction/command';
import { View } from '../src/interaction/view';
import { ViewUpdater } from '../src/interaction/viewUpdater';
import { parse, save, snapshot } from '../src/io/native';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);
const one = (job: unknown): Shape => runJob(oc, job as Job).shapes![0]!;
const at = (s: Shape, m: Mat3D = I3): Placed => ({ brep: s.brep!, m, ...(s.features && { features: s.features }) });
const hole = (s: Shape, spec: HoleSpec, p: Vec3, dir: Vec3) => one({ op: 'hole', a: at(s), spec, spots: [{ p, dir }] });
/** Patrzymy wzdłuż y: x w prawo, z w górę, a przekrój zostawia to, co ma większe y. */
const FRONT = { right: { x: 1, y: 0, z: 0 }, up: { x: 0, y: 0, z: 1 }, back: { x: 0, y: -1, z: 0 } };
const view = (s: Shape, y?: number, more: object = {}): Projection => runJob(oc, { op: 'project', a: [at(s)], frame: FRONT, ...(y !== undefined && { cut: { x: 0, y, z: 0 } }), ...more } as Job).projection!;
/** Położenia pionowych osi i środki krzyży. */
const spots = (l: readonly Curve[] = []) => { const segs = l.flatMap((c) => (c.t === 'seg' ? [c] : [])); return [...new Set(segs.map((c) => ((c.a.x + c.b.x) / 2).toFixed(1)))].map(Number).sort((a, b) => a - b); };
const DOWN = { x: 0, y: 0, z: -1 }; const Y = { x: 0, y: 1, z: 0 };

describe('osie na przekroju', () => {
  it('ma je przecięty otwór, a zasłonięty za płaszczyzną tylko razem z liniami niewidocznymi', () => {
    let s = one({ op: 'box', w: 90, d: 40, h: 20 }); s = hole(s, { d: 6, depth: null }, { x: 15, y: 10, z: 99 }, DOWN); s = hole(s, { d: 6, depth: null }, { x: 45, y: 30, z: 99 }, DOWN); s = hole(s, { d: 8, depth: null }, { x: 75, y: 13, z: 99 }, DOWN);
    const cut = view(s, 10); expect(spots(cut.axes)).toEqual([15, 75]); expect(spots(cut.behind)).toEqual([45]); expect(spots(view(s).axes)).toEqual([15, 45, 75]); expect(view(s).behind).toBeUndefined();
  });
  it('widoczne za płaszczyzną zostają: czop na wierzchu, otwór w dalszej ścianie i walec', () => {
    const plate = one({ op: 'box', w: 90, d: 40, h: 20 }); const s = one({ op: 'union', a: [at(plate)], b: [at(one({ op: 'cylinder', r: 5, h: 15 }), shift3(30, 30, 20))] }); expect(spots(view(s, 10).axes)).toEqual([30]);
    const pit = one({ op: 'subtract', a: [at(s)], b: [at(one({ op: 'box', w: 40, d: 25, h: 15 }), shift3(45, 0, 5))] }); const h = hole(pit, { d: 6, depth: null }, { x: 65, y: 99, z: 12 }, { x: 0, y: -1, z: 0 }); expect(spots(view(h, 10).axes)).toEqual([30, 65]);
    const blind = hole(plate, { d: 6, depth: 8 }, { x: 20, y: 99, z: 10 }, { x: 0, y: -1, z: 0 }); expect(spots(view(blind, 10).axes)).toEqual([]); expect(spots(view(blind, 10).behind)).toEqual([20]);
  });
  it('w przekroju łamanym i cząstkowym też', () => {
    let s = one({ op: 'box', w: 90, d: 40, h: 20 }); s = hole(s, { d: 6, depth: null }, { x: 15, y: 10, z: 99 }, DOWN); s = hole(s, { d: 6, depth: null }, { x: 45, y: 30, z: 99 }, DOWN); const loop = [{ x: 5, y: -5 }, { x: 60, y: -5 }, { x: 60, y: 25 }, { x: 5, y: 25 }];
    const part = view(s, undefined, { cutouts: { key: 'k', list: [{ loop, depth: -10 }] } }); expect(spots(part.axes)).toEqual([15]); expect(Y.y).toBe(1);
  });
  it('na arkuszu zasłonięta oś pojawia się razem z liniami niewidocznymi, a plik ją pamięta', async () => {
    const doc = new Drawing(); const w = new View(); w.width = 1200; w.height = 800; const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => runJob(oc, job))(), cancel: () => {} }); const updater = new ViewUpdater(doc, solve, () => {}); const cad = new CommandManager({ doc, view: w, selection: new Selection(doc), print: () => {}, redraw: () => {}, ui: () => {}, changed: () => {}, solve }, COMMANDS); const type = (...rows: string[]) => rows.forEach((r) => cad.submit(r));
    let s = one({ op: 'box', w: 90, d: 40, h: 20 }); s = hole(s, { d: 6, depth: null }, { x: 15, y: 10, z: 99 }, DOWN); s = hole(s, { d: 6, depth: null }, { x: 45, y: 30, z: 99 }, DOWN); doc.transact('t', (tx) => { tx.add({ type: 'solid', shape: s, m: I3 }); }); const l = doc.transact('a', (tx) => addLayout(doc, tx, {}, false)); doc.activate(l.id); type('RZUTY', 'S', '1', 'G', '200,140', ''); await updater.ready();
    const top = [...doc.entities.values()].find((e): e is ViewEnt => e.type === 'view')!; type('PRZEKROJ'); cad.answer({ t: 'pick', e: top, p: v(210, 140) }); type('150,130', '250,130', '200,220'); expect(cad.ask?.prompt ?? 'koniec').toBe('koniec'); await updater.ready(); const cut = () => [...doc.entities.values()].find((e): e is ViewEnt => e.type === 'view' && !!e.section)!; const count = () => doc.views.lines(cut())!.axes.length; expect(cut()).toBeTruthy(); const bare = count(); expect(bare).toBe(1);
    doc.transact('h', (tx) => tx.replace({ ...cut(), hidden: true })); await updater.ready(); expect(count()).toBe(2); const raw = save(doc); const back = new Drawing(); back.load(parse(raw)); expect(JSON.stringify(snapshot(back))).toBe(JSON.stringify(snapshot(doc)));
  });
});
