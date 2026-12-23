import { describe, expect, it } from 'vitest';
import { Drawing } from '../src/document/document';
import { boundsOf, curvesOf, explode, measure, transform } from '../src/document/entity';
import { DEFAULT_LAYER, type Draft, type Entity } from '../src/document/types';
import { sampleDrawing } from '../src/document/sample';
import { glyph, textStrokes } from '../src/document/strokeFont';
import { dimLabel } from '../src/document/dimension';
import { compose, inverse, mirroring, rotation, scaling, translation } from '../src/geometry/mat';
import { flatten } from '../src/geometry/curves';
import { TAU, v } from '../src/geometry/vec';
import { snapshot } from '../src/io/native';

const line = (x: number): Draft => ({ type: 'line', a: v(x, 0), b: v(x + 1, 1) });
const state = (d: Drawing) => JSON.stringify(snapshot(d));

describe('transakcje', () => {
  it('cała transakcja to jeden krok undo', () => {
    const d = new Drawing();
    d.transact('a', (tx) => tx.addMany([line(0), line(5), line(9)]));
    expect(d.entities.size).toBe(3);
    d.undo();
    expect(d.entities.size).toBe(0);
    d.redo();
    expect(d.entities.size).toBe(3);
  });
  it('cofa także warstwy, bloki i ustawienia', () => {
    const d = new Drawing();
    const before = state(d);
    d.transact('x', (tx) => {
      tx.setLayer({ ...DEFAULT_LAYER, name: 'Osie', color: '#ff0000' });
      tx.setBlock({ name: 'B', base: v(0, 0), entities: [] });
      tx.set({ currentLayer: 'Osie', annoScale: 50 });
      tx.add(line(1));
    });
    const after = state(d);
    d.undo();
    expect(state(d)).toBe(before);
    d.redo();
    expect(state(d)).toBe(after);
  });
  it('wyjątek i rollback przywracają stan i nie zostawiają śladu w historii', () => {
    const d = new Drawing();
    d.transact('a', (tx) => tx.add(line(0)));
    const before = state(d);
    expect(() => d.transact('b', (tx) => { tx.erase(1); tx.add(line(3)); throw new Error('stop'); })).toThrow('stop');
    expect(state(d)).toBe(before);
    d.undo();
    expect(d.entities.size).toBe(0);
  });
  it('obiekt dodany i usunięty w tej samej transakcji nie trafia do historii', () => {
    const d = new Drawing();
    d.transact('a', (tx) => { const e = tx.add(line(0)); tx.erase(e.id); });
    expect(d.canUndo).toBe(false);
  });
  it('losowy ciąg zmian cofa się i ponawia dokładnie, a indeks zgadza się z modelem', () => {
    const d = new Drawing();
    let s = 5;
    const r = (n: number) => { s = (s * 1103515245 + 12345) % 2147483648; return s % n; };
    const states = [state(d)];
    for (let k = 0; k < 120; k++) {
      d.transact(`k${k}`, (tx) => {
        for (let i = 0; i <= r(4); i++) {
          const ids = [...d.entities.keys()];
          const id = ids[r(Math.max(1, ids.length))];
          const op = r(3);
          if (op === 0 || id === undefined) tx.add(line(r(1000)));
          else if (op === 1) tx.modify(id, (e) => transform(e, translation(v(r(50), r(50)))));
          else tx.erase(id);
        }
      });
      if (state(d) !== states[states.length - 1]) states.push(state(d));
    }
    const box = { minX: 100, minY: -10, maxX: 400, maxY: 40 };
    const brute = [...d.entities.values()].filter((e) => { const b = boundsOf(e, d); return b.minX <= box.maxX && b.maxX >= box.minX && b.minY <= box.maxY && b.maxY >= box.minY; });
    expect(d.search(box).map((e) => e.id)).toEqual(brute.map((e) => e.id).sort((a, b) => a - b));
    const last = state(d);
    for (let i = states.length - 1; i >= 0; i--) { expect(state(d)).toBe(states[i]); d.undo(); }
    while (d.redo());
    expect(state(d)).toBe(last);
  });
});

describe('obiekty', () => {
  const d = new Drawing();
  sampleDrawing(d);
  d.transact('elipsa', (tx) => tx.addMany([
    { type: 'ellipse', c: v(3, 4), major: v(10, 5), ratio: 0.4, t0: 0, t1: TAU },
    { type: 'ellipse', c: v(3, 4), major: v(10, 5), ratio: 0.4, t0: 1, t1: 4 },
    { type: 'arc', c: v(1, 1), r: 5, a0: 5, a1: 1 },
  ]));
  const cloud = (e: Entity) => curvesOf(e, d, 1e-4).flatMap((c) => flatten(c, 1e-3));

  it('przykład ma wszystkie zakreskowane obszary i obrys', () => {
    expect([...d.entities.values()].filter((e) => e.type === 'hatch')).toHaveLength(4);
    expect(d.extents()!.maxX).toBeGreaterThan(200);
  });
  it('przekształcenie i odwrotne daje ten sam kształt, dla każdego typu', () => {
    const m = compose(rotation(0.7, v(3, 2)), compose(mirroring(v(0, 0), v(1, 3)), scaling(2.5, 2.5, v(9, 9))));
    for (const e of d.entities.values()) {
      const back = transform(transform(e, m), inverse(m));
      const [a, b] = [boundsOf(e, d), boundsOf(back, d)];
      if (e.type === 'text' || e.type === 'dim') continue; // tekst celowo zostaje czytelny po lustrze
      for (const k of ['minX', 'minY', 'maxX', 'maxY'] as const) expect(b[k], `${e.type} ${k}`).toBeCloseTo(a[k], 4);
    }
  });
  it('nierówne skalowanie okręgu i łuku daje elipsę o tych samych punktach', () => {
    const m = scaling(3, 0.5);
    for (const e of d.entities.values()) {
      if (e.type !== 'arc' && e.type !== 'circle' && e.type !== 'ellipse') continue;
      const out = boundsOf(transform(e, m), d);
      const pts = cloud(e).map((p) => v(p.x * 3, p.y * 0.5));
      expect(out.maxX).toBeCloseTo(Math.max(...pts.map((p) => p.x)), 1);
      expect(out.minY).toBeCloseTo(Math.min(...pts.map((p) => p.y)), 1);
    }
  });
  it('rozbicie bloku zostawia ten sam kształt', () => {
    const ins = [...d.entities.values()].find((e) => e.type === 'insert')!;
    const parts = explode(ins, d)!.map((p, i) => ({ layer: '0', color: null, linetype: null, weight: null, ...p, id: i }) as Entity);
    const [a, b] = [boundsOf(ins, d), parts.map((p) => boundsOf(p, d))];
    expect(Math.max(...b.map((k) => k.maxX))).toBeCloseTo(a.maxX);
  });
  it('pole i długość', () => {
    expect(measure({ id: 1, layer: '0', color: null, linetype: null, weight: null, type: 'polyline', closed: true, pts: [v(0, 0), v(4, 0), v(4, 3), v(0, 3)] }, d)).toEqual({ length: 14, area: 12 });
  });
  it('polskie litery mają własne kształty, a nieznany znak widać', () => {
    for (const ch of 'ąćęłńóśźżĄĆĘŁŃÓŚŹŻ') expect(glyph(ch).strokes.length, ch).toBeGreaterThan(glyph(ch.normalize('NFD')[0]!.replace('ł', 'l').replace('Ł', 'L')).strokes.length);
    expect(glyph('漢').strokes).toHaveLength(1);
    expect(textStrokes({ p: v(0, 0), text: 'A\nB', h: 1, rot: 0, ha: 'left', va: 'base' }).flat().some((p) => p.y < -1)).toBe(true);
  });
  it('opis wymiaru', () => {
    const base = { id: 1, layer: '0', color: null, linetype: null, weight: null, type: 'dim', a: v(0, 0), b: v(3, 4), at: v(9, 9) } as const;
    expect(dimLabel({ ...base, kind: 'aligned' }, d.settings)).toBe('5');
    expect(dimLabel({ ...base, kind: 'diameter', text: '6×<> H7' }, d.settings)).toBe('6×Ø10 H7');
    expect(dimLabel({ ...base, kind: 'linear', angle: Math.PI / 2 }, d.settings)).toBe('4');
  });
});
