import { boxOf } from '../geometry/bbox';
import { type Vec, add, dist, len, lerp, mul, normAngle, perp, polar, sub, v } from '../geometry/vec';
import type { Vec3 } from '../geometry/mat3d';
import { frameOf, project } from '../document/looks';
import { isProfile, recut, slid } from '../document/profile';
import { cutLine, slidePath, spaced } from '../document/steps';
import { arcCurve, imageCorners, transform, viewportCorners } from '../document/entity';
import { box3 } from '../document/solid';
import { scaling, translation } from '../geometry/mat';
import { arcFrom3, bulgeOf, pathCurves, pointAt } from '../geometry/curves';
import { GAP } from '../document/breaks';
import { centred, detailCircle } from '../document/detail';
import { fromZero, viewOf, zeroMark } from '../document/holeTable';
import { hiddenOn } from '../document/projection';
import type { Drawing } from '../document/document';
import { isMark, settle, stands, undocked } from '../document/finish';
import { isDatum, isFrame, settleDatum } from '../document/gtol';
import { type Draft, type Entity, type Settings, type ViewportEnt, paperUnit, type ViewEnt } from '../document/types';

/** Uchwyt: punkt na obiekcie i przepis, jak zmienia go przeciągnięcie. */
export interface Grip { p: Vec; move: (to: Vec) => Entity; shape: 'point' | 'side'; /** Co pokazać przy przeciąganiu poza samym obiektem. */ preview?: (to: Vec) => Draft[]; /** Wielkość ustawiana na oko: bez przyciągania. */ noSnap?: true }

/** Uchwyt w środku każdego przekroju cząstkowego przesuwa jego granicę. */
function openings(doc: Drawing, e: ViewEnt): Grip[] {
  const map = doc.views.map(e);
  return doc.views.cutouts(e).flatMap((c, i): Grip[] => {
    const b = boxOf(c.loop);
    const mid = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
    if (hiddenOn(map, mid)) return [];
    return [{ p: map.toPaper(mid), shape: 'point', noSnap: true, move: (to) => { const q = map.toPlane(to); return { ...e, cutouts: e.cutouts!.map((x, k) => (k === i ? { ...x, pts: x.pts.map((p) => ({ x: p.x + q.x - mid.x, y: p.y + q.y - mid.y })) } : x)) }; } }];
  });
}

/** Okno między narożnikami a i b. Środek widoku przesuwa się tak, żeby zawartość została w tym samym miejscu kartki. */
export function resizeViewport(e: ViewportEnt, a: Vec, b: Vec, factor = 1): ViewportEnt {
  const [w, h] = [Math.max(Math.abs(b.x - a.x), 1), Math.max(Math.abs(b.y - a.y), 1)];
  const p = lerp(a, b, 0.5);
  return { ...e, p, w, h, center: { x: e.center.x + (p.x - e.p.x) / factor, y: e.center.y + (p.y - e.p.y) / factor } };
}

/** factor = ile mm papieru ma jednostka modelu; potrzebny tylko rzutom. s przydaje się znakom chropowatości, których wielkość zależy od skali opisu. */
const dist3 = (a: Vec3, b: Vec3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
export function gripsOf(e: Entity, factor = 1, s?: Settings, doc?: Drawing): Grip[] {
  const shift = (from: Vec): Grip => ({ p: from, shape: 'point', move: (to) => transform(e, translation(sub(to, from))) });
  switch (e.type) {
    case 'line': return [
      { p: e.a, shape: 'point', move: (a) => ({ ...e, a }) },
      shift(lerp(e.a, e.b, 0.5)),
      { p: e.b, shape: 'point', move: (b) => ({ ...e, b }) },
    ];
    case 'circle': return [shift(e.c), ...[0, 1, 2, 3].map((q): Grip => ({
      p: polar(e.c, (q * Math.PI) / 2, e.r), shape: 'point', move: (to) => ({ ...e, r: Math.max(dist(to, e.c), 1e-9) }),
    }))];
    case 'arc': {
      const c = arcCurve(e);
      const [p, m, q] = [pointAt(c, 0), pointAt(c, 0.5), pointAt(c, 1)];
      const through = (a: Vec, b: Vec, d: Vec): Entity => {
        const k = arcFrom3(a, b, d);
        if (!k) return e;
        const s = k.sweep > 0 ? k.a0 : k.a0 + k.sweep;
        return { ...e, c: k.c, r: k.r, a0: normAngle(s), a1: normAngle(s + Math.abs(k.sweep)) };
      };
      return [
        { p, shape: 'point', move: (to) => through(to, m, q) },
        { p: m, shape: 'point', move: (to) => through(p, to, q) },
        { p: q, shape: 'point', move: (to) => through(p, m, to) },
        shift(e.c),
      ];
    }
    case 'polyline': {
      const n = e.pts.length;
      const verts = e.pts.map((pt, i): Grip => ({
        p: { x: pt.x, y: pt.y }, shape: 'point',
        move: (to) => ({ ...e, pts: e.pts.map((q, j) => (j === i ? { ...q, x: to.x, y: to.y } : q)) }),
      }));
      if (n > 200) return verts;
      const sides: Grip[] = [];
      for (let i = 0; i < (e.closed ? n : n - 1); i++) {
        const a = e.pts[i]!;
        const j = (i + 1) % n;
        const b = e.pts[j]!;
        const [c] = pathCurves({ pts: [a, b], closed: false });
        if (!c) continue;
        const m = pointAt(c, 0.5);
        sides.push({
          p: m, shape: 'side',
          move: (to) => {
            // Łuk zmienia wypukłość, prosty bok przesuwa się równolegle.
            if (a.bulge) return { ...e, pts: e.pts.map((q, k) => (k === i ? { ...q, bulge: bulgeOf(arcFrom3(a, to, b)?.sweep ?? 0) } : q)) };
            const d = sub(to, m);
            return { ...e, pts: e.pts.map((q, k) => (k === i || k === j ? { ...q, x: q.x + d.x, y: q.y + d.y } : q)) };
          },
        });
      }
      return [...verts, ...sides];
    }
    case 'ellipse': {
      const minor = mul(perp(e.major), e.ratio);
      return [
        shift(e.c),
        ...[1, -1].map((s): Grip => ({
          p: add(e.c, mul(e.major, s)), shape: 'point',
          move: (to) => {
            const major = mul(sub(to, e.c), s);
            const l = len(major);
            return l > 1e-9 ? { ...e, major, ratio: Math.min(1e3, len(minor) / l) } : e;
          },
        })),
        ...[1, -1].map((s): Grip => ({
          p: add(e.c, mul(minor, s)), shape: 'point',
          move: (to) => ({ ...e, ratio: Math.max(1e-4, dist(to, e.c) / len(e.major)) }),
        })),
      ];
    }
    case 'image': {
      const q = imageCorners(e);
      return [
        shift(lerp(q[0], q[2], 0.5)),
        // Narożnik zmienia wielkość z zachowaniem proporcji; przeciwległy stoi w miejscu.
        ...q.map((p, i): Grip => ({
          p, shape: 'point',
          move: (to) => {
            const o = q[(i + 2) % 4]!;
            const d = sub(p, o);
            const k = (d.x * (to.x - o.x) + d.y * (to.y - o.y)) / (d.x * d.x + d.y * d.y || 1);
            return k > 1e-4 ? transform(e, scaling(k, undefined, o)) : e;
          },
        })),
      ];
    }
    case 'viewport': return [
      shift(e.p),
      // Narożnik zmienia rozmiar okna, przeciwległy zostaje na miejscu, a model na papierze się nie przesuwa.
      ...viewportCorners(e).map((p, i): Grip => ({
        p, shape: 'point', move: (to) => resizeViewport(e, viewportCorners(e)[(i + 2) % 4]!, to, factor),
      })),
    ];
    case 'point': case 'text': case 'insert': return [shift(e.p)];
    case 'view': {
      if (doc && e.section?.path && !e.detail) {
        const own = shift(e.p);
        const on = doc.views.parent(e);
        const line = on && cutLine(frameOf(on), e.section, (p) => doc.views.map(on).toPaper(p));
        if (!on || !line) return [own];
        // Uchwyt na każdym odcinku linii cięcia przesuwa go równolegle.
        const flat = e.section.path.map((p) => project(frameOf(on), p));
        const main = e.section.path.findIndex((p) => dist3(p, e.section!.through) < 1e-9);
        const move = (i: number) => (to: Vec): Vec[] | null => {
          const [a, b] = [flat[i]!, flat[i + 1]!];
          const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
          const q = doc.views.map(on).toPlane(to);
          return slidePath(flat, i, ((b.x - a.x) * (q.y - a.y) - (b.y - a.y) * (q.x - a.x)) / l);
        };
        return [own, ...line.pts.slice(1).map((p, i): Grip => ({
          p: { x: (p.x + line.pts[i]!.x) / 2, y: (p.y + line.pts[i]!.y) / 2 }, shape: 'side',
          move: (to) => { const next = move(i)(to); if (!next) return e; const path = spaced(frameOf(on), next); return { ...e, section: { ...e.section!, path, through: path[Math.max(main, 0)]! } }; },
          preview: (to) => { const next = move(i)(to); return next ? [{ type: 'polyline', closed: false, pts: next.map((z) => doc.views.map(on).toPaper(z)) }] : []; },
        }))];
      }
      if (doc && isProfile(e)) {
        const on = doc.views.parent(e);
        const own: Grip = { p: e.p, shape: 'point', move: (to) => slid(doc, e, to) };
        if (!on || e.section.profile === 'on' || hiddenOn(doc.views.map(on), project(frameOf(on), e.o))) return [own];
        // Drugi uchwyt stoi w miejscu cięcia na rzucie i przesuwa samo cięcie.
        return [own, { p: doc.views.map(on).toPaper(project(frameOf(on), e.o)), shape: 'point', move: (to) => recut(doc, e, to) }];
      }
      if (doc && e.breaks && !e.detail) {
        const map = doc.views.map(e);
        const { body } = doc.views.lines(e);
        // Uchwyt na każdym brzegu przerwania; przeciągnięty chowa więcej albo mniej.
        const paper = (axis: 'x' | 'y', s: number): Vec => { const q = map.toPaper({ x: s, y: s }); return axis === 'x' ? { x: q.x, y: (body.minY + body.maxY) / 2 } : { x: (body.minX + body.maxX) / 2, y: q.y }; };
        return [shift(e.p), ...openings(doc, e), ...e.breaks.flatMap((z, i) => (!map.breaks.some((w) => w.axis === z.axis && w.a <= z.a && w.b >= z.b) ? [] : (['a', 'b'] as const).map((side): Grip => ({
          p: paper(z.axis, z[side]), shape: 'point', noSnap: true,
          move: (to) => {
            const s = map.toPlane(to)[z.axis];
            const least = (GAP * 1.5) / map.k;
            const next = side === 'a' ? { ...z, a: Math.min(s, z.b - least) } : { ...z, b: Math.max(s, z.a + least) };
            return { ...e, breaks: e.breaks!.map((w, k) => (k === i ? next : w)) };
          },
        }))))];
      }
      const ring = doc && detailCircle(doc, e);
      if (!ring || !e.detail) return [shift(e.p), ...(doc && !e.detail ? openings(doc, e) : [])];
      // Środek i brzeg kółka na rzucie, z którego szczegół jest wycięty.
      const size = (to: Vec) => Math.max(dist(to, ring.c), 0.5);
      const { detail } = e;
      return [shift(e.p),
        { p: ring.c, shape: 'point', move: (to) => centred(doc, e, to), preview: (to) => [{ type: 'circle', c: to, r: ring.r }] },
        { p: polar(ring.c, Math.PI * 1.75, ring.r), shape: 'point', move: (to) => ({ ...e, detail: { ...detail, r: (detail.r * size(to)) / ring.r } }), preview: (to) => [{ type: 'circle', c: ring.c, r: size(to) }], noSnap: true }];
    }
    case 'parts': return [shift(e.p)];
    case 'holes': {
      const view = doc && viewOf(doc, e);
      const map = view && doc.views.map(view);
      return [shift(e.p), ...(map && !hiddenOn(map, e.zero) ? [{ p: map.toPaper(e.zero), shape: 'point' as const, move: (to: Vec) => fromZero(doc, e, map.toPlane(to)), preview: (to: Vec) => zeroMark(to).drafts }] : [])];
    }
    case 'leader': if (isMark(e)) {
      const tip = e.tips[0]!;
      const still = stands(e);
      const n = e.finish.n ?? Math.PI / 2;
      const move = (to: Vec): Entity => ({ ...e, tips: [to], ...(still && { at: to }), finish: undocked(e.finish) });
      if (!s || e.finish.all) return [{ p: tip, shape: 'point', move }];
      // Drugi uchwyt siedzi w połowie znaku; przeciągnięty na drugą stronę krawędzi przestawia go, a dalej wyprowadza strzałkę.
      return [{ p: tip, shape: 'point', move }, { p: still ? polar(tip, n, 1.4 * s.dimText * paperUnit(s) * (e.size ?? 1)) : e.at, shape: 'point', move: (to) => settle(e, to, polar(v(0, 0), n - Math.PI / 2, 1), s) }];
    }
    if (isDatum(e)) {
      const tip = e.tips[0]!;
      const move = (to: Vec): Entity => ({ ...e, tips: [to], at: add(e.at, sub(to, tip)) });
      return [{ p: tip, shape: 'point', move }, ...(s ? [{ p: e.at, shape: 'point' as const, move: (to: Vec) => settleDatum(e, to, polar(v(0, 0), (e.datum.n ?? Math.PI / 2) - Math.PI / 2, 1), s) }] : [])];
    }
    // Ramka bez strzałki przesuwa się w całości.
    if (isFrame(e) && e.tips.length === 1 && stands(e)) return [{ p: e.at, shape: 'point', move: (at) => ({ ...e, at, tips: [at] }) }];
    return [
      { p: e.at, shape: 'point', move: (at) => ({ ...e, at }) },
      ...e.tips.map((p, i): Grip => ({ p, shape: 'point', move: (to) => ({ ...e, tips: e.tips.map((q, k) => (k === i ? to : q)) }) })),
    ];
    case 'dim': return [
      { p: e.a, shape: 'point', move: (a) => ({ ...e, a }) },
      { p: e.b, shape: 'point', move: (b) => ({ ...e, b }) },
      { p: e.at, shape: 'point', move: (at) => ({ ...e, at }) },
      ...(e.c ? [{ p: e.c, shape: 'point' as const, move: (c: Vec) => ({ ...e, c }) }] : []),
    ];
    case 'solid': { const b = box3(e); return [shift({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 })]; }
    case 'hatch': {
      const first = e.loops[0]?.pts[0];
      return first ? [shift({ x: first.x, y: first.y })] : [];
    }
  }
}
