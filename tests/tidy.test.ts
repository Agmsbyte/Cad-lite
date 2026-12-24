import { describe, expect, it } from 'vitest';
import { LOOKS } from '../src/document/looks';
import { type Curve, arc, circle, lengthOf, seg } from '../src/geometry/curves';
import { chains, tidy } from '../src/geometry/tidy';
import { TAU, v } from '../src/geometry/vec';

const total = (l: readonly Curve[]) => l.reduce((s, c) => s + lengthOf(c), 0);

describe('porządkowanie linii rzutu', () => {
  it('scala kawałki jednej krawędzi, także odwrócone i nachodzące na siebie', () => {
    const { visible } = tidy([seg(v(0, 0), v(4, 0)), seg(v(10, 0), v(3, 0)), seg(v(12, 0), v(15, 0)), seg(v(0, 0), v(0, 5)), seg(v(0, 5), v(0, 0))]);
    expect(visible).toHaveLength(3);
    expect(total(visible)).toBeCloseTo(18);
  });
  it('niewidoczna linia zostaje tylko tam, gdzie nie ma widocznej', () => {
    const { hidden } = tidy([seg(v(2, 0), v(4, 0))], [seg(v(0, 0), v(10, 0)), seg(v(0, 1), v(10, 1))]);
    expect(hidden).toHaveLength(3);
    expect(total(hidden)).toBeCloseTo(18);
  });
  it('łuki jednego okręgu składają się w okrąg, a przykryte znikają', () => {
    const c = v(5, 5);
    const r = tidy([arc(c, 3, 1, 3), arc(c, 3, 1 + TAU, -(TAU - 3))], [circle(c, 3), circle(c, 4)]);
    expect(r.visible).toHaveLength(1);
    expect(Math.abs((r.visible[0] as { sweep: number }).sweep)).toBeCloseTo(TAU);
    expect(r.hidden).toHaveLength(1);
    const half = tidy([arc(c, 3, -1, 2)], [circle(c, 3)]);
    expect(half.visible).toHaveLength(1);
    expect(half.hidden).toHaveLength(1);
    expect(total(half.visible)).toBeCloseTo(6);
    expect(total(half.hidden)).toBeCloseTo(3 * (TAU - 2));
  });
  it('działa daleko od zera i dla linii prawie pionowych z obu stron', () => {
    const [x, y] = [5e6, 7e6];
    const { visible } = tidy([seg(v(x, y), v(x + 1e-9, y + 10)), seg(v(x, y + 5), v(x - 1e-9, y + 20)), seg(v(x + 50, y), v(x + 60, y))]);
    expect(visible).toHaveLength(2);
    expect(total(visible)).toBeCloseTo(30, 4);
  });
  it('równoległe krawędzie cienkiej blachy nie zlewają się', () => {
    expect(tidy([seg(v(0, 0), v(1000, 0)), seg(v(0, 0.5), v(1000, 0.5))]).visible).toHaveLength(2);
    expect(tidy([], [])).toEqual({ visible: [], hidden: [] });
  });
  it('łamana z krzywej wraca jako jeden ciąg, a naroża i rozgałęzienia go przerywają', () => {
    const oval = Array.from({ length: 61 }, (_, i) => v(20 * Math.cos((i * TAU) / 60), 8 * Math.sin((i * TAU) / 60)));
    const bits = oval.slice(1).map((p, i) => (i % 2 ? seg(oval[i]!, p) : seg(p, oval[i]!)));
    // Kolejność i zwrot kawałków nie mają znaczenia.
    const mixed = [...bits.filter((_, i) => i % 3 === 0), ...bits.filter((_, i) => i % 3 !== 0)];
    const closed = chains(mixed, 1e-6);
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ closed: true, pts: { length: 60 } });
    expect(chains(bits.slice(5, 20), 1e-6)).toMatchObject([{ closed: false, pts: { length: 16 } }]);
    const square = [v(0, 0), v(9, 0), v(9, 9), v(0, 9)];
    expect(chains(square.map((p, i) => seg(p, square[(i + 1) % 4]!)), 1e-6)).toHaveLength(4);
    expect(chains([seg(v(0, 0), v(5, 0)), seg(v(5, 0), v(10, 0.5)), seg(v(5, 0), v(10, -0.5))], 1e-6)).toHaveLength(3);
    expect(chains([], 1)).toEqual([]);
  });
  it('osie każdego widoku są prostopadłe i prawoskrętne', () => {
    for (const { right: r, up: u, back: b } of Object.values(LOOKS)) {
      const n = { x: r.y * u.z - r.z * u.y, y: r.z * u.x - r.x * u.z, z: r.x * u.y - r.y * u.x };
      for (const k of ['x', 'y', 'z'] as const) expect(n[k]).toBeCloseTo(b[k]);
    }
  });
});
