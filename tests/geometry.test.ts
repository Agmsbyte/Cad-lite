import { describe, expect, it } from 'vitest';
import { type Curve, arc, arcFrom3, bulgeCurve, circle, circleFrom3, closestPoint, curveBox, curvesToPath, distanceTo, endOf, flatten, pathCurves, pointAt, seg, signedArea, startOf, tangentPoints } from '../src/geometry/curves';
import { intersect } from '../src/geometry/intersect';
import { apply, compose, inverse, isSimilarity, mirroring, rotation, scaling, translation } from '../src/geometry/mat';
import { offsetPath } from '../src/geometry/offset';
import { findRegion } from '../src/geometry/region';
import { clipSegment, scanline } from '../src/geometry/clip';
import { TAU, dist, v } from '../src/geometry/vec';

/** Powtarzalny generator, żeby błąd dało się odtworzyć. */
export function rng(seed: number): (lo: number, hi: number) => number {
  let s = seed;
  return (lo, hi) => { s = (s * 1664525 + 1013904223) >>> 0; return lo + (s / 2 ** 32) * (hi - lo); };
}
const square = (x: number, y: number, a: number) => ({ closed: true, pts: [v(x, y), v(x + a, y), v(x + a, y + a), v(x, y + a)] });
const areaOf = (p: Parameters<typeof pathCurves>[0]) => signedArea(pathCurves(p));

describe('przekształcenia', () => {
  it('odwrotność przywraca punkt', () => {
    const r = rng(1);
    for (let i = 0; i < 200; i++) {
      const m = compose(translation(v(r(-1e4, 1e4), r(-1e4, 1e4))), compose(rotation(r(0, 7)), scaling(r(0.1, 5), r(0.1, 5))));
      const p = v(r(-1e3, 1e3), r(-1e3, 1e3));
      expect(dist(apply(inverse(m), apply(m, p)), p)).toBeLessThan(1e-7);
    }
  });
  it('lustro zachowuje punkty osi i jest podobieństwem', () => {
    const m = mirroring(v(1, 1), v(4, 5));
    expect(dist(apply(m, v(4, 5)), v(4, 5))).toBeLessThan(1e-12);
    expect(isSimilarity(m)).toBe(true);
    expect(isSimilarity(scaling(1, 2))).toBe(false);
  });
});

describe('przecięcia', () => {
  it('odcinki krzyżują się w jednym punkcie', () => {
    const [h] = intersect(seg(v(0, 0), v(10, 10)), seg(v(0, 10), v(10, 0)));
    expect(h!.p).toEqual({ x: 5, y: 5 });
  });
  it('linia z samą sobą zwraca całą linię', () => {
    const s = seg(v(1, 2), v(7, 9));
    const h = intersect(s, s);
    expect(h.map((k) => k.p)).toEqual([s.a, s.b]);
    expect(h.every((k) => k.overlap)).toBe(true);
  });
  it('równoległe i rozłączne nie mają punktów wspólnych', () => {
    expect(intersect(seg(v(0, 0), v(10, 0)), seg(v(0, 1), v(10, 1)))).toEqual([]);
    expect(intersect(seg(v(0, 0), v(1, 0)), seg(v(2, 0), v(3, 0)))).toEqual([]);
  });
  it('styczna dotyka okręgu raz, także daleko od zera', () => {
    for (const o of [0, 1e6]) expect(intersect(seg(v(o - 10, o + 5), v(o + 10, o + 5)), circle(v(o, o), 5))).toHaveLength(1);
  });
  it('odcinek zerowej długości nie wywołuje błędu', () => {
    expect(intersect(seg(v(1, 1), v(1, 1)), seg(v(0, 0), v(2, 2)))).toEqual([]);
    expect(intersect(seg(v(1, 1), v(1, 1)), circle(v(0, 0), 1))).toEqual([]);
  });
  it('łuk ogranicza przecięcia okręgu', () => {
    const upper = arc(v(0, 0), 5, 0, Math.PI);
    expect(intersect(seg(v(0, -10), v(0, 10)), upper)).toHaveLength(1);
    expect(intersect(seg(v(0, -10), v(0, 10)), circle(v(0, 0), 5))).toHaveLength(2);
  });
  it('punkty przecięcia losowych krzywych leżą na obu krzywych', () => {
    const r = rng(7);
    const make = (): Curve => (r(0, 1) < 0.5
      ? seg(v(r(-50, 50), r(-50, 50)), v(r(-50, 50), r(-50, 50)))
      : arc(v(r(-50, 50), r(-50, 50)), r(1, 40), r(0, TAU), r(-TAU, TAU)));
    let n = 0;
    for (let i = 0; i < 3000; i++) {
      const [a, b] = [make(), make()];
      for (const h of intersect(a, b)) {
        n++;
        expect(distanceTo(a, h.p)).toBeLessThan(1e-6);
        expect(distanceTo(b, h.p)).toBeLessThan(1e-6);
        expect(dist(pointAt(a, h.t1), h.p)).toBeLessThan(1e-6);
      }
    }
    expect(n).toBeGreaterThan(500);
  });
});

describe('krzywe', () => {
  it('bulge 1 to półokrąg', () => {
    const c = bulgeCurve(v(0, 0), v(10, 0), 1);
    expect(c.t).toBe('arc');
    expect(pointAt(c, 0.5).y).toBeCloseTo(-5);
  });
  it('krzywe i polilinia to ta sama figura', () => {
    const r = rng(3);
    const pts = Array.from({ length: 12 }, () => ({ x: r(0, 100), y: r(0, 100), bulge: r(-2, 2) }));
    const again = curvesToPath(pathCurves({ pts, closed: true }), true);
    expect(areaOf(again)).toBeCloseTo(areaOf({ pts, closed: true }), 6);
  });
  it('najbliższy punkt nie jest dalej niż gęsta próbka', () => {
    const r = rng(9);
    for (let i = 0; i < 300; i++) {
      const c = arc(v(0, 0), r(1, 20), r(0, TAU), r(-TAU, TAU));
      const p = v(r(-30, 30), r(-30, 30));
      const sampled = Math.min(...Array.from({ length: 400 }, (_, k) => dist(pointAt(c, k / 399), p)));
      expect(dist(closestPoint(c, p), p)).toBeLessThanOrEqual(sampled + 1e-9);
    }
  });
  it('spłaszczenie mieści się w tolerancji i w obrysie', () => {
    const c = arc(v(3, 4), 50, 1, 4);
    const pts = flatten(c, 0.01);
    const b = curveBox(c);
    for (let i = 1; i < pts.length; i++) {
      const m = v((pts[i]!.x + pts[i - 1]!.x) / 2, (pts[i]!.y + pts[i - 1]!.y) / 2);
      expect(50 - dist(m, c.c)).toBeLessThan(0.0101);
      expect(pts[i]!.x).toBeLessThanOrEqual(b.maxX + 1e-9);
    }
  });
  it('okrąg i łuk przez trzy punkty', () => {
    expect(circleFrom3(v(0, 0), v(1, 1), v(2, 2))).toBeNull();
    const c = arcFrom3(v(5, 0), v(0, 5), v(-5, 0))!;
    expect(c.r).toBeCloseTo(5);
    expect(dist(startOf(c), v(5, 0))).toBeLessThan(1e-9);
    expect(dist(endOf(c), v(-5, 0))).toBeLessThan(1e-9);
  });
  it('punkty styczności dają kąt prosty', () => {
    for (const t of tangentPoints(v(10, 0), v(0, 0), 5)) expect(t.x * (10 - t.x) + t.y * -t.y).toBeCloseTo(0);
  });
});

describe('odsunięcie', () => {
  it('kwadrat na zewnątrz i do środka', () => {
    expect(areaOf(offsetPath(square(0, 0, 10), 2)[0]!)).toBeCloseTo(36);
    expect(areaOf(offsetPath(square(0, 0, 10), -2)[0]!)).toBeCloseTo(196);
  });
  it('zbyt duże odsunięcie znika', () => expect(offsetPath(square(0, 0, 10), 6)).toEqual([]));
  it('przewężenie dzieli figurę na dwie części', () => {
    const hourglass = { closed: true, pts: [v(0, 0), v(10, 0), v(10, 4.5), v(20, 4.5), v(20, 0), v(30, 0), v(30, 10), v(20, 10), v(20, 5.5), v(10, 5.5), v(10, 10), v(0, 10)] };
    const parts = offsetPath(hourglass, 1);
    expect(parts).toHaveLength(2);
    for (const p of parts) expect(areaOf(p)).toBeCloseTo(64);
  });
  it('każdy punkt wyniku jest w zadanej odległości od oryginału', () => {
    const r = rng(21);
    for (let k = 0; k < 60; k++) {
      const n = 7;
      const pts = Array.from({ length: n }, (_, i) => ({ x: Math.cos((i * TAU) / n) * r(20, 60), y: Math.sin((i * TAU) / n) * r(20, 60), bulge: r(0, 1) < 0.3 ? r(-0.4, 0.4) : 0 }));
      const path = { closed: true, pts };
      const src = pathCurves(path);
      for (const d of [3, -3]) for (const p of offsetPath(path, d)) for (const c of pathCurves(p)) for (const t of [0.1, 0.5, 0.9])
        expect(Math.min(...src.map((s) => distanceTo(s, pointAt(c, t))))).toBeGreaterThan(3 - 1e-4);
    }
  });
});

describe('wykrywanie konturu', () => {
  const lines = (p: ReturnType<typeof square>) => pathCurves(p);
  it('znajduje oczko między przecinającymi się liniami', () => {
    const c = [seg(v(-5, 0), v(20, 0)), seg(v(-5, 10), v(20, 10)), seg(v(0, -5), v(0, 20)), seg(v(10, -5), v(10, 20))];
    const r = findRegion(c, v(5, 5))!;
    expect(areaOf(r.outer)).toBeCloseTo(100);
    expect(r.outer.pts).toHaveLength(4);
    expect(findRegion(c, v(15, 5))).toBeNull();
  });
  it('wyspa staje się otworem, a wnętrze wyspy osobnym obszarem', () => {
    const c = [...lines(square(0, 0, 100)), circle(v(50, 50), 10)];
    const r = findRegion(c, v(5, 5))!;
    expect(r.holes).toHaveLength(1);
    expect(Math.abs(areaOf(r.holes[0]!))).toBeCloseTo(Math.PI * 100, 6);
    expect(areaOf(findRegion(c, v(50, 50))!.outer)).toBeCloseTo(Math.PI * 100, 6);
  });
  it('dwa zachodzące okręgi dają soczewkę', () => {
    const r = findRegion([circle(v(0, 0), 10), circle(v(10, 0), 10)], v(5, 0))!;
    expect(areaOf(r.outer)).toBeCloseTo(2 * 100 * (Math.PI / 3 - Math.sqrt(3) / 4), 6);
  });
  it('ślepa linia i duplikaty krawędzi nie psują wyniku', () => {
    const c = [...lines(square(0, 0, 10)), ...lines(square(0, 0, 10)), seg(v(0, 5), v(5, 5))];
    expect(areaOf(findRegion(c, v(7, 7))!.outer)).toBeCloseTo(100);
  });
  it('otwarty kształt nie ma obszaru', () => expect(findRegion(lines(square(0, 0, 10)).slice(0, 3), v(5, 5))).toBeNull());
});

describe('przycinanie', () => {
  const box = { minX: 0, minY: 0, maxX: 10, maxY: 10 };
  it('odcinek', () => {
    expect(clipSegment(-5, 5, 15, 5, box)).toEqual([0, 5, 10, 5]);
    expect(clipSegment(-5, 20, 15, 20, box)).toBeNull();
  });
  it('linia skanująca omija otwór', () => {
    const sq = (a: number, b: number) => [v(a, a), v(b, a), v(b, b), v(a, b)];
    expect(scanline(5, [sq(0, 10), sq(3, 7)])).toEqual([[0, 3], [7, 10]]);
  });
});

describe('duże współrzędne', () => {
  // Układ geodezyjny PL-2000: miliony metrów od zera, a szczegóły w centymetrach.
  const O = v(7_500_000, 5_800_000);
  const box = (d: number, a: number) => ({ closed: true, pts: [v(O.x + d, O.y + d), v(O.x + d + a, O.y + d), v(O.x + d + a, O.y + d + a), v(O.x + d, O.y + d + a)] });
  it('blisko położone przecięcia pozostają osobnymi punktami', () => {
    const c = circle(v(O.x, O.y), 0.01);
    const h = intersect(seg(v(O.x - 1, O.y + 0.009), v(O.x + 1, O.y + 0.009)), c);
    expect(h).toHaveLength(2);
    expect(dist(h[0]!.p, h[1]!.p)).toBeCloseTo(2 * Math.sqrt(0.01 ** 2 - 0.009 ** 2), 6);
  });
  it('kontur i odsunięcie', () => {
    const r = findRegion([...pathCurves(box(0, 1)), circle(v(O.x + 0.5, O.y + 0.5), 0.05)], v(O.x + 0.1, O.y + 0.1))!;
    expect(areaOf(r.outer)).toBeCloseTo(1, 6);
    expect(r.holes).toHaveLength(1);
    expect(areaOf(offsetPath(box(0, 1), 0.1)[0]!)).toBeCloseTo(0.64, 6);
  });
});
