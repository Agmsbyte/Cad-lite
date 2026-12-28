import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadForNode } from '../scripts/occt';
import { COMMANDS } from '../src/commands';
import { type BoltPlan, holdBolts } from '../src/commands/bolts';
import { holdLid } from '../src/commands/lid';
import { holdScrew } from '../src/commands/screws';
import { holdThickness } from '../src/commands/shell';
import { Drawing } from '../src/document/document';
import { faceCount, faceTriangles } from '../src/document/faces';
import { jointsOf, screwFor } from '../src/document/joints';
import { LOOKS } from '../src/document/looks';
import { PARTS_COLS, applyParts, partsOf } from '../src/document/parts';
import { addViewSheet } from '../src/document/viewSet';
import type { PartsEnt, ScrewMark, Shape, SolidEnt, ViewEnt } from '../src/document/types';
import { curveBox, pathCurves, signedArea } from '../src/geometry/curves';
import { I3, type Mat3D, shift3 } from '../src/geometry/mat3d';
import { CommandManager, Selection } from '../src/interaction/command';
import { View } from '../src/interaction/view';
import { parse, save, snapshot } from '../src/io/native';
import { runJob } from '../src/kernel/ops';
import type { HoleSpec, Job, JobResult, Placed } from '../src/kernel/protocol';

let oc: OpenCascadeInstance;
beforeAll(async () => { oc = await loadForNode(); }, 30000);
const run = (job: unknown) => runJob(oc, job as Job);
const one = (job: unknown): Shape => run(job).shapes![0]!;
const at = (s: Shape, m: Mat3D = I3): Placed => ({ brep: s.brep!, m, ...(s.features && { features: s.features }), ...(s.hollow && { hollow: s.hollow }), ...(s.cover && { cover: s.cover }), ...(s.screw && { screw: true as const }) });
const flat = (s: Shape, z: number) => Array.from({ length: faceCount(s) }, (_, i) => i).filter((i) => faceTriangles(s, i).flat().every((p) => Math.abs(p.z - z) < 1e-6));
const box = (w: number, d: number, h: number) => one({ op: 'box', w, d, h });
const drill = (s: Shape, spec: HoleSpec, x: number, y: number) => one({ op: 'hole', a: at(s), spec, spots: [{ p: { x, y, z: 99 }, dir: { x: 0, y: 0, z: -1 } }] });
const screw = (norm: ScrewMark['norm'], size: string, length: number, k = 1) => one({ op: 'screw', mark: { norm, size, length }, k });
const span = (s: Shape, k: 0 | 1 | 2) => { const l = s.pos.filter((_, i) => i % 3 === k); return [Math.min(...l), Math.max(...l)]; };
const TAP: HoleSpec = { d: 5, depth: 20, thread: { name: 'M6', d: 6, core: 5, length: 15 } };
const part = (id: number, shape: Shape, m: Mat3D = I3) => ({ id, shape, m });
/** Blok z gwintem M6 pod płytą grubości 10, środek w (20, 20). */
const pair = (hole: Partial<HoleSpec> = {}) => [part(1, drill(box(40, 40, 30), TAP, 20, 20)), part(2, drill(box(40, 40, 10), { d: 6.6, depth: null, ...hole }, 20, 20), shift3(0, 0, 30))];

describe('kształt śruby', () => {
  it('wymiary z norm, gwint i oznaczenie', () => {
    const a = screw('ISO 4762', 'M6', 20); expect(span(a, 2)).toEqual([expect.closeTo(-20, 6), expect.closeTo(6, 6)]); expect(span(a, 0)[1]).toBeCloseTo(5, 2); expect(a.screw).toEqual({ norm: 'ISO 4762', size: 'M6', length: 20 }); expect(a.features).toHaveLength(1); expect(a.features![0]).toMatchObject({ kind: 'stud', d: expect.closeTo(6, 6), thread: { name: 'M6', d: expect.closeTo(6, 6) } });
    const c = screw('ISO 10642', 'M6', 20); expect(span(c, 2)).toEqual([expect.closeTo(-20, 6), expect.closeTo(0, 6)]); expect(span(c, 0)[1]).toBeCloseTo(6.7, 2); const h = screw('ISO 4017', 'M8', 30); expect(span(h, 2)).toEqual([expect.closeTo(-30, 6), expect.closeTo(5.3, 6)]); expect(span(h, 0)[1]! * 2).toBeGreaterThan(13); expect(a.volume!).toBeGreaterThan(Math.PI * (9 * 20 + 25 * 6) * 0.8);
    const long = screw('ISO 4762', 'M6', 60); expect(long.features![0]!.thread!.length).toBeCloseTo(24, 0); const inch = screw('ISO 4762', 'M6', 20, 0.1); expect(span(inch, 2)[0]).toBeCloseTo(-2, 6); expect(inch.screw!.length).toBe(20);
    expect(() => screw('ISO 4762', 'M7', 20)).toThrow(/M7/); expect(() => screw('ISO 4762', 'M6', 0)).toThrow();
  });
});

describe('połączenia', () => {
  it('otwór przelotowy w osi gwintu, z rodzajem pogłębienia i długością', () => {
    const [j] = jointsOf(pair(), 1); expect(j).toMatchObject({ head: 2, tap: 1, size: 'M6', seat: '' }); expect(j!.at).toMatchObject({ x: expect.closeTo(20, 6), y: expect.closeTo(20, 6), z: expect.closeTo(40, 6) }); expect(j!.dir.z).toBeCloseTo(-1, 9); expect(j!.grip).toBeCloseTo(10, 6); expect(screwFor(j!, 1)).toEqual({ norm: 'ISO 4762', size: 'M6', length: 25 }); expect(screwFor(j!, 1, { norm: 'ISO 4017' })).toEqual({ norm: 'ISO 4017', size: 'M6', length: 25 }); expect(screwFor(j!, 1, { length: 16 })!.length).toBe(16); expect(screwFor(j!, 1, { length: 60 })!.length).toBe(25);
    const [b] = jointsOf(pair({ head: { kind: 'bore', d: 11, depth: 6.4 } }), 1); expect(b!.seat).toBe('bore'); expect(b!.at.z).toBeCloseTo(33.6, 6); expect(screwFor(b!, 1)).toMatchObject({ norm: 'ISO 4762', length: 16 }); const [c] = jointsOf(pair({ head: { kind: 'sink', d: 13.4, depth: 3.4 } }), 1); expect(c!.at.z).toBeCloseTo(40, 6); expect(screwFor(c!, 1, { norm: 'ISO 4017' })).toMatchObject({ norm: 'ISO 10642', length: 25 });
  });
  it('dwie płyty jedna na drugiej, a obok osi, z odstępem i bez otworu nic', () => {
    const [a, b] = pair(); const top = part(3, drill(box(40, 40, 5), { d: 6.6, depth: null }, 20, 20), shift3(0, 0, 40)); const [j] = jointsOf([a!, b!, top], 1); expect(j).toMatchObject({ head: 3, tap: 1 }); expect(j!.grip).toBeCloseTo(15, 6); expect(jointsOf([a!, { ...b!, m: shift3(1, 0, 30) }], 1)).toHaveLength(0); expect(jointsOf([a!, { ...b!, m: shift3(0, 0, 50) }], 1)).toHaveLength(0); expect(jointsOf([a!], 1)).toHaveLength(0);
    const turn: Mat3D = [1, 0, 0, 0, 0, 1, 0, -1, 0, 5, 6, 7]; const spun = (p: { m: Mat3D }) => { const [x, y, z] = [p.m[9], p.m[10], p.m[11]]; return [...turn.slice(0, 9), turn[0] * x + turn[3] * y + turn[6] * z + 5, turn[1] * x + turn[4] * y + turn[7] * z + 6, turn[2] * x + turn[5] * y + turn[8] * z + 7] as unknown as Mat3D; }; const [r] = jointsOf([{ ...a!, m: spun(a!) }, { ...b!, m: spun(b!) }], 1); expect(r!.grip).toBeCloseTo(10, 6); expect(r!.dir.y).toBeCloseTo(1, 9);
  });
});

describe('śruba na przekroju', () => {
  const area = (loops: readonly (readonly { pts: readonly object[] }[])[]) => loops.reduce((s, f) => s + f.reduce((q, l, i) => q + Math.abs(signedArea(pathCurves({ ...(l as { pts: { x: number; y: number }[] }), closed: true }))) * (i ? -1 : 1), 0), 0);
  const view = (parts: Placed[], y = 20) => run({ op: 'project', a: parts, frame: LOOKS.front, cut: { x: 0, y, z: 0 } }).projection!;
  it('wzdłuż osi stoi cała, bez kreskowania, a kreskowanie innych części się na niej kończy', () => {
    const [a, b] = pair(); const s = screw('ISO 4762', 'M6', 25); const parts = [at(a!.shape), at(b!.shape, b!.m), at(s, shift3(20, 20, 40))]; const p = view(parts); expect(p.cuts!.some((c) => c.part === 2)).toBe(false);
    // Blok: 40×30 bez otworu Ø5 na 20 z czubkiem i bez śruby Ø6 wkręconej na 15; płyta bez otworu Ø6,6.
    const block = 40 * 30 - (5 * 20 + 2.5 * (2.5 / Math.sqrt(3))) - (6 - 5) * 15; expect(area(p.cuts!.filter((c) => c.part === 0).map((c) => c.loops as never))).toBeCloseTo(block, 0); expect(area(p.cuts!.filter((c) => c.part === 1).map((c) => c.loops as never))).toBeCloseTo(400 - 66, 3);
    const wide = p.visible.map(curveBox); expect(wide.some((q) => Math.abs(q.minX - 15) < 0.05 && q.maxY > 45)).toBe(true); expect(p.threads!.visible.length).toBeGreaterThan(0);
    // Cienkie linie gwintu otworu zostają tylko pod śrubą, a na śrubie leżą na jej rdzeniu.
    const thin = p.threads!.visible.map(curveBox); const outer = thin.filter((q) => Math.abs(Math.abs(q.minX - 20) - 3) < 0.02 && q.maxX - q.minX < 0.01); expect(outer.every((q) => q.maxY < 15.6)).toBe(true); expect(thin.some((q) => Math.abs(Math.abs(q.minX - 20) - 2.46) < 0.1 && q.maxY > 16)).toBe(true);
  });
  it('w poprzek jest cięta jak wszystko, a przed płaszczyzną znika', () => {
    const [a, b] = pair(); const s = screw('ISO 4762', 'M6', 25); const parts = [at(a!.shape), at(b!.shape, b!.m), at(s, shift3(20, 20, 40))]; const p = run({ op: 'project', a: parts, frame: LOOKS.top, cut: { x: 0, y: 0, z: 35 } }).projection!; expect(area(p.cuts!.filter((c) => c.part === 2).map((c) => c.loops as never))).toBeCloseTo(Math.PI * 9, 2);
    const far = view(parts, 30); expect(far.cuts!.some((c) => c.part === 2)).toBe(false); expect(far.visible.map(curveBox).some((q) => q.maxY > 41)).toBe(false);
  });
});

describe('SRUBY', () => {
  let doc: Drawing; let cad: CommandManager; let sel: Selection; let log: string[];
  const solve = (job: Job) => ({ done: (async (): Promise<JobResult> => runJob(oc, job))(), cancel: () => {} });
  const type = async (...rows: string[]) => { for (const r of rows) { cad.submit(r); for (let i = 0; i < 2500 && cad.ask?.kind === 'wait'; i++) await new Promise((x) => setTimeout(x, 4)); } };
  const solids = () => [...doc.entitiesOf(0).values()].filter((e): e is SolidEnt => e.type === 'solid'); const screws = () => solids().filter((e) => e.shape.screw); const marks = () => screws().map((e) => `${e.shape.screw!.norm} ${e.shape.screw!.size}×${e.shape.screw!.length}`);
  const PLAN: BoltPlan = { size: 'M3', head: 'sink', post: 7, count: null };
  const clash = (a: Shape, ma: Mat3D, b: Shape, mb: Mat3D) => { try { return one({ op: 'intersect', a: [at(a, ma)], b: [at(b, mb)] }).volume!; } catch { return 0; } };
  beforeEach(async () => {
    doc = new Drawing(); log = []; sel = new Selection(doc); holdBolts(null); holdLid(null); holdThickness(null); holdScrew(null); const view = new View(); view.width = 800; view.height = 600; view.scale = 5; cad = new CommandManager({ doc, view, selection: sel, print: (m) => log.push(m), redraw: () => {}, ui: () => {}, changed: () => {}, solve }, COMMANDS);
    const b = box(80, 50, 30); doc.transact('t', (tx) => { tx.add({ type: 'solid', shape: one({ op: 'shell', a: at(b), faces: flat(b, 30), t: 3 }), m: shift3(10, 0, 0) }); }); holdLid({ plate: 3, height: 5, width: 2, gap: 0.2 }); await type('POKRYWA'); holdBolts(PLAN); await type('SKRECANIE'); sel.clear();
  });
  it('wstawia śruby w pokrywę, jedną wspólną bryłą, i cofa jednym krokiem', async () => {
    const was = JSON.stringify(snapshot(doc)); await type('SRUBY'); expect(log.at(-1)).toBe('Wstawiono śruby: 4× ISO 10642 M3×10'); expect(marks()).toEqual(Array(4).fill('ISO 10642 M3×10')); expect(new Set(screws().map((e) => e.shape)).size).toBe(1); const lid = solids()[1]!; expect(screws().every((e) => e.fastens!.part === lid.id)).toBe(true); for (const e of screws()) { expect(e.m[11]).toBeCloseTo(33, 6); expect(clash(e.shape, e.m, lid.shape, lid.m)).toBeLessThan(0.05); }
    await type('SRUBY'); expect(screws()).toHaveLength(4); expect(log.at(-1)).toBe('Śruby są już na swoich miejscach'); doc.undo(); expect(JSON.stringify(snapshot(doc))).toBe(was); doc.transact('x', (tx) => { tx.erase(solids()[1]!.id); }); await type('SRUBY'); expect(log.at(-1)).toMatch(/^Nie ma miejsc na śruby/);
  }, 20000);
  it('idą za pokrywą: grubsza płyta, inne śruby, nowa ścianka i brak śrub', async () => {
    await type('SRUBY'); const ids = screws().map((e) => e.id); holdLid({ plate: 6, height: 5, width: 2, gap: 0.2 }); await type('POKRYWA'); expect(screws().map((e) => e.id)).toEqual(ids); expect(marks()[0]).toBe('ISO 10642 M3×12'); expect(screws()[0]!.m[11]).toBeCloseTo(36, 6); expect(log.at(-1)).toMatch(/Wstawione śruby to teraz M3×12$/);
    const [shell] = solids(); const x0 = screws().map((e) => e.m[9]).sort(); holdThickness({ solid: shell!.id, t: 4 }); await type('SKORUPA'); expect(screws().map((e) => e.id)).toEqual(ids); expect(screws().map((e) => e.m[9]).sort()).not.toEqual(x0); holdBolts({ size: 'M4', head: '', post: 9, count: null }); sel.clear(); await type('SKRECANIE'); expect(marks()).toEqual(Array(4).fill('ISO 4762 M4×16')); holdBolts('none'); await type('SKRECANIE'); expect(screws()).toHaveLength(0);
  }, 30000);
  it('pokrywa na boku dostaje śruby u siebie, a panel zmienia długość i normę', async () => {
    const lid = solids()[1]!; doc.transact('m', (tx) => { tx.replace({ ...lid, m: shift3(210, 0, 0) }); }); await type('SRUBY'); expect(screws()).toHaveLength(4); expect(screws().every((e) => e.m[9] > 200)).toBe(true); holdScrew({ id: screws()[0]!.id, length: 8 }); await type('SRUBY'); expect(marks()).toEqual(Array(4).fill('ISO 10642 M3×8')); expect(screws()[0]!.fastens!.length).toBe(8); holdLid({ plate: 3, height: 4, width: 2, gap: 0.2 }); await type('POKRYWA'); expect(marks()[0]).toBe('ISO 10642 M3×8');
    holdBolts({ size: 'M4', head: '', post: 9, count: null }); await type('SKRECANIE'); holdScrew({ id: screws()[0]!.id, norm: 'ISO 4017' }); await type('SRUBY'); expect(marks()[0]).toMatch(/^ISO 4017 M4/); expect(marks()).toHaveLength(4);
  }, 30000);
  it('wykaz części liczy śruby widoczne na arkuszu, a rzuty z listą brył je pokazują', async () => {
    const [shell, lid] = solids(); const sheet = doc.transact('a', (tx) => addViewSheet(doc, tx, { name: 'A' }, [shell!.id, lid!.id]))!; doc.transact('w', (tx) => { tx.add({ type: 'parts', p: { x: 100, y: 100 }, cols: PARTS_COLS, rows: [], up: false }, sheet.id); }); const table = () => partsOf(doc, sheet.id)[0] as PartsEnt; expect(table().rows).toHaveLength(0);
    await type('SRUBY'); expect(table().rows).toEqual([['1', 'Śruba M3×10', '4', '', 'ISO 10642', '']]); expect([...doc.entitiesOf(sheet.id).values()].filter((e): e is ViewEnt => e.type === 'view').every((v) => screws().every((s) => v.sources!.includes(s.id)))).toBe(true);
    doc.transact('mat', (tx) => { applyParts(doc, tx, table(), [{ from: '1', cells: ['7', 'Śruba M3×10', '4', 'A2-70', 'ISO 10642', ''] }], PARTS_COLS); }); holdLid({ plate: 6, height: 5, width: 2, gap: 0.2 }); await type('POKRYWA'); expect(table().rows).toEqual([['7', 'Śruba M3×12', '4', 'A2-70', 'ISO 10642', '']]); doc.transact('d', (tx) => { tx.erase(screws()[0]!.id); }); expect(table().rows[0]![2]).toBe('3');
    doc.transact('r', (tx) => { applyParts(doc, tx, table(), [], PARTS_COLS); }); doc.transact('d', (tx) => { tx.erase(screws()[0]!.id); }); expect(table().rows).toHaveLength(0); const text = save(doc); expect(JSON.parse(text).version).toBe(26); const back = parse(text); expect(back.entities.filter((e): e is SolidEnt => e.type === 'solid' && !!e.shape.screw)).toHaveLength(2);
  }, 30000);
  it('kopia zestawu trzyma swoje śruby, a zmieniona śruba staje się zwykłą bryłą', async () => {
    await type('SRUBY'); sel.replace(solids().map((e) => e.id)); await type('KOPIUJ', '0,0', '300,0', ''); if (cad.active) cad.cancel(); const all = solids(); expect(screws()).toHaveLength(8); const lids = all.filter((e) => e.shape.cover); expect(screws().slice(4).every((e) => e.fastens!.part === lids[1]!.id)).toBe(true); const cut = one({ op: 'hole', a: at(screws()[0]!.shape), spec: { d: 1, depth: null }, spots: [{ p: { x: 0, y: 0, z: 99 }, dir: { x: 0, y: 0, z: -1 } }] }); expect(cut.screw).toBeUndefined();
  }, 20000);
});
