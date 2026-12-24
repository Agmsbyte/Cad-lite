import { describe, expect, it } from 'vitest';
import type { SolidEnt } from '../src/document/types';
import { I3, type Mat3D, shift3 } from '../src/geometry/mat3d';
import { Camera, hitEdge, hitSolid, onPlane, riseAt } from '../src/interaction/camera';
import { boxShape } from './shapes';

const cam = () => { const c = new Camera(); c.width = 800; c.height = 600; return c; };
const solid = (id: number, m: Mat3D = I3) => ({ id, layer: '0', color: null, linetype: null, weight: null, type: 'solid', shape: boxShape(10, 20, 30), m }) as SolidEnt;
const close = (a: object, b: object) => { for (const [k, x] of Object.entries(b)) expect((a as Record<string, number>)[k]).toBeCloseTo(x as number, 6); };

describe('kamera 3D', () => {
  it('widoki podstawowe mają osie tam, gdzie na rysunku technicznym', () => {
    const c = cam();
    c.scale = 10;
    c.look('top');
    close(c.toScreen({ x: 1, y: 2, z: 5 }), { x: 410, y: 280 });
    c.look('front');
    close(c.toScreen({ x: 1, y: 2, z: 5 }), { x: 410, y: 250 });
    c.look('right');
    close(c.toScreen({ x: 1, y: 2, z: 5 }), { x: 420, y: 250 });
    expect(c.toScreen({ x: 9, y: 0, z: 0 }).depth).toBeGreaterThan(c.toScreen({ x: 1, y: 0, z: 0 }).depth);
    c.look('iso');
    // W izometrii trzy osie mają na ekranie tę samą długość.
    const l = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(([x, y, z]) => { const p = c.toScreen({ x: x!, y: y!, z: z! }); return Math.hypot(p.x - 400, p.y - 300); });
    close(l, { 0: l[2]!, 1: l[2]! });
  });
  it('piksel, promień i płaszczyzna rysunku zgadzają się w każdym położeniu', () => {
    const c = cam();
    for (let i = 0; i < 40; i++) {
      c.orbit(i * 13, i * 7);
      c.pan(i, -i);
      c.zoomAt({ x: 100 + i, y: 50 }, 1.05);
      const p = { x: 12.5, y: -7.25, z: 0 };
      const s = c.toScreen(p);
      const q = onPlane(c.ray(s));
      if (q) close(q, { x: 12.5, y: -7.25 });
    }
    c.look('front');
    expect(onPlane(c.ray({ x: 400, y: 300 }))).toBeNull();
  });
  it('powiększanie trzyma punkt pod kursorem, a dopasowanie mieści bryłę w oknie', () => {
    const c = cam();
    c.look('iso');
    const at = { x: 200, y: 450 };
    const before = onPlane(c.ray(at))!;
    c.zoomAt(at, 3);
    close(onPlane(c.ray(at))!, before);
    c.fit({ minX: 1000, minY: 0, minZ: 0, maxX: 1100, maxY: 50, maxZ: 400 });
    for (const x of [1000, 1100]) for (const y of [0, 50]) for (const z of [0, 400]) {
      const s = c.toScreen({ x, y, z });
      expect(s.x > 0 && s.x < 800 && s.y > 0 && s.y < 600).toBe(true);
    }
  });
  it('promień trafia w najbliższą bryłę', () => {
    const c = cam();
    c.scale = 10;
    c.look('front');
    const list = [solid(1, shift3(0, 100, 0)), solid(2), solid(3, shift3(500, 0, 0))];
    const s = c.toScreen({ x: 5, y: 0, z: 15 });
    expect(hitSolid(c.ray(s), list)?.e.id).toBe(2);
    expect(hitSolid(c.ray({ x: 5, y: 5 }), list)).toBeNull();
    // Odbita bryła ma odwrócone trójkąty i też musi dać się wskazać.
    expect(hitSolid(c.ray(c.toScreen({ x: -5, y: 0, z: 15 })), [solid(4, [-1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0])])?.e.id).toBe(4);
  });
  it('wskazuje widoczną krawędź pod kursorem, a zasłoniętej nie', () => {
    const c = cam();
    c.scale = 10;
    c.look('front');
    const list = [solid(1), solid(2, shift3(0, 100, 0))];
    // Z przodu pionowa krawędź x = 10 ma przed sobą tylko bryłę 1.
    const hit = hitEdge(c, { ...c.toScreen({ x: 10, y: 0, z: 15 }), x: c.toScreen({ x: 10, y: 0, z: 15 }).x + 4 }, list, 8)!;
    expect(hit.e.id).toBe(1);
    const e = hit.e.shape.edges[hit.i]!;
    expect([e[0], e[1], e[3], e[4]]).toEqual([10, 0, 10, 0]);
    expect(hitEdge(c, c.toScreen({ x: 5, y: 0, z: 15 }), list, 8)).toBeNull();
    // Krawędź za ścianą: z góry widać górne, a nie dolne.
    c.look('top');
    c.orbit(0, -30);
    const low = c.toScreen({ x: 5, y: 20, z: 0 });
    expect(hitEdge(c, low, [solid(1)], 4)).toBeNull();
    const high = hitEdge(c, c.toScreen({ x: 5, y: 20, z: 30 }), [solid(1)], 4)!;
    expect(high.e.shape.edges[high.i]!.filter((_, i) => i % 3 === 2)).toEqual([30, 30]);
    // Siatka bez dokładnego kształtu nie ma krawędzi do zaokrąglenia.
    const { brep: _, ...mesh } = boxShape(10, 20, 30);
    expect(hitEdge(c, c.toScreen({ x: 5, y: 20, z: 30 }), [{ ...solid(1), shape: mesh }], 4)).toBeNull();
  });
  it('wysokość pokazana myszą liczy się wzdłuż pionu', () => {
    const c = cam();
    c.look('iso');
    expect(riseAt(c, { x: 3, y: 4 }, c.toScreen({ x: 3, y: 4, z: 25 }))).toBeCloseTo(25);
    expect(riseAt(c, { x: 3, y: 4 }, c.toScreen({ x: 3, y: 4, z: -8 }))).toBeCloseTo(-8);
    c.look('top');
    expect(riseAt(c, { x: 3, y: 4 }, { x: 10, y: 10 })).toBeNull();
  });
});
