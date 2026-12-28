import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { Drawing } from '../src/document/document';
import { faceCount, faceTriangles } from '../src/document/faces';
import type { Shape, SolidEnt } from '../src/document/types';
import { I3, type Mat3D, shift3 } from '../src/geometry/mat3d';
import { CommandManager, Selection } from '../src/interaction/command';
import { View } from '../src/interaction/view';
import { runJob } from '../src/kernel/ops';
import type { Job, Placed } from '../src/kernel/protocol';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);
const one = (job: unknown): Shape => runJob(oc, job as Job).shapes![0]!;
const at = (s: Shape, m: Mat3D = I3): Placed => ({ brep: s.brep!, m, ...(s.features && { features: s.features }), ...(s.hollow && { hollow: s.hollow }) });
const flat = (s: Shape, z: number) => Array.from({ length: faceCount(s) }, (_, i) => i).filter((i) => faceTriangles(s, i).flat().every((p) => Math.abs(p.z - z) < 1e-6));
const fillet = (s: Shape, size: number, test: (e: readonly number[]) => boolean) => one({ op: 'fillet', a: at(s), edges: s.edges.filter(test), size });
const upright = (e: readonly number[]) => Math.abs(e[2]! - e.at(-1)!) > 1;
const low = (e: readonly number[]) => e.every((n, i) => i % 3 !== 2 || Math.abs(n) < 1e-6);

/** Skorupa pudełka z promieniem rv krawędzi pionowych i rb przy dnie. */
const make = (w: number, d: number, h: number, rv: number, rb: number, t: number) => { const b = fillet(fillet(one({ op: 'box', w, d, h }), rv, upright), rb, low); return one({ op: 'shell', a: at(b), faces: flat(b, h), t }); };
/** Pole ścianki w kwadracie o boku a przy narożu pionowym. */
const corner = (a: number, r: number, t: number) => { const cut = (x: number) => (1 - Math.PI / 4) * x * x; return a * a - cut(r) - ((a - t) ** 2 - cut(Math.max(r - t, 0))); };

describe('naroża skorupy z większym zaokrągleniem dna', () => {
  it('cięcie w narożu daje dokładnie tyle materiału, ile jest w ściance', () => {
    for (const [w, d, h, rv, rb, t] of [[84, 74.5, 37, 3, 5, 2], [60, 50, 37, 3, 5, 2], [60, 50, 30, 2.5, 4, 2], [60, 50, 30, 3, 3.5, 2], [60, 50, 30, 5, 3, 2]] as const) {
      const s = make(w, d, h, rv, rb, t); const tool = one({ op: 'box', w: 6 + 1, d: 6 + 1, h: 15 }); const v = one({ op: 'intersect', a: [at(s)], b: [at(tool, shift3(-1, -1, 10))] }).volume!; expect(v / 15, `R${rv} R${rb} t${t}`).toBeCloseTo(corner(6, rv, t), 3);
      const deep = one({ op: 'box', w: 11, d: 11, h: 11 }); const [a, b] = [one({ op: 'intersect', a: [at(s)], b: [at(deep, shift3(-1, -1, -1))] }).volume!, one({ op: 'subtract', a: [at(s)], b: [at(deep, shift3(-1, -1, -1))] }).volume!]; expect(a + b, `suma R${rv} R${rb}`).toBeCloseTo(s.volume!, 1);
    }
  }, 60000);
  it('takie skorupy powstają, a wynik mówi, jak cienkie jest naroże', () => {
    for (const [rv, rb, least] of [[3, 5, 1.87], [3, 8, 1.63], [4, 6, 1.9], [6, 8, 1.92]] as const) { const b = fillet(fillet(one({ op: 'box', w: 60, d: 50, h: 30 }), rv, upright), rb, low); const r = runJob(oc, { op: 'shell', a: at(b), faces: flat(b, 30), t: 2 } as Job); expect(r.shapes![0]!.hollow).toBeDefined(); expect(r.least!).toBeGreaterThan(least); expect(r.least!).toBeLessThan(least + 0.02); }
    const b = fillet(fillet(one({ op: 'box', w: 60, d: 50, h: 30 }), 5, upright), 3, low); expect(runJob(oc, { op: 'shell', a: at(b), faces: flat(b, 30), t: 2 } as Job).least).toBeUndefined();
  }, 60000);
  it('komenda podaje grubość naroża', async () => {
    const doc = new Drawing(); const log: string[] = []; const sel = new Selection(doc); const view = new View(); view.width = 800; view.height = 600; const cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {}, solve: (job: Job) => ({ done: (async () => runJob(oc, job))(), cancel: () => {} }) }, COMMANDS);
    const b = fillet(fillet(one({ op: 'box', w: 60, d: 50, h: 30 }), 3, upright), 5, low); doc.transact('t', (tx) => { tx.add({ type: 'solid', shape: b, m: I3 }); }); const wait = async () => { for (let i = 0; i < 2000 && cad.ask?.kind === 'wait'; i++) await new Promise((x) => setTimeout(x, 4)); };
    const e = [...doc.entities.values()][0] as SolidEnt; cad.submit('SKORUPA'); cad.submit('2'); cad.answer({ t: 'face', e, i: flat(b, 30)[0]! }); cad.submit(''); await wait(); expect(log.at(-1)).toMatch(/ścianka 2, zostało \d+% materiału\. W zaokrąglonych narożach ścianka ma co najmniej 1,87$/);
  }, 30000);
});
