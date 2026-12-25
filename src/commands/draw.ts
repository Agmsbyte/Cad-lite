import { type Curve, type PVertex, isFull, arcFrom3, bulgeCurve, bulgeOf, circleFrom3, distanceTo, tangentAt, tangentBulge } from '../geometry/curves';
import { type Vec, TAU, add, angleOf, cross, dist, mid, mul, normAngle, perp, polar, sub, dot, norm } from '../geometry/vec';
import { linearAngle } from '../document/dimension';
import { linked, roundTip, skipOf } from '../document/dimLinks';
import { linkedLeader } from '../document/leaderLinks';
import { curvesOf } from '../document/entity';
import { viewUnder, viewsOf } from '../document/viewSet';
import { canBound, outlineAt } from '../document/hatch';
import { fitModel, scaleLabel, viewportDraft } from '../document/layout';
import { type DimEnt, type Draft, type LeaderEnt, type Entity, type HatchEnt, UNIT_MM, paperUnit } from '../document/types';
import { type CommandContext, type CommandDef, type Script, askEntity, askNumber, askObjects, askPoint, askText, needPoint } from '../interaction/command';
import { HATCHES } from '../render/patterns';

const line = (a: Vec, b: Vec): Draft => ({ type: 'line', a, b });

function* drawLine(ctx: CommandContext): Script {
  const pts = [yield* needPoint('Punkt początkowy')];
  const ids: number[] = [];
  for (;;) {
    const from = pts[pts.length - 1]!;
    const keywords = [
      ...(pts.length > 2 ? [{ key: 'Z', label: 'Zamknij' }] : []),
      ...(ids.length ? [{ key: 'C', label: 'Cofnij' }] : []),
    ];
    const p = yield* askPoint('Następny punkt', { base: from, keywords, preview: (q) => [line(from, q)] });
    if (p === null) return;
    if (p === 'Z') { ctx.tx.add(line(from, pts[0]!)); return; }
    if (p === 'C') { ctx.tx.erase(ids.pop()!); pts.pop(); continue; }
    if (typeof p === 'string' || dist(p, from) === 0) continue;
    ids.push(ctx.tx.add(line(from, p)).id);
    pts.push(p);
  }
}

function* drawPolyline(ctx: CommandContext): Script {
  const pts: PVertex[] = [yield* needPoint('Punkt początkowy')];
  let arcs = false;
  const heading = (): Vec => {
    if (pts.length < 2) return { x: 1, y: 0 };
    return tangentAt(bulgeCurve(pts[pts.length - 2]!, pts[pts.length - 1]!, pts[pts.length - 2]!.bulge), 1);
  };
  const extended = (q: Vec): PVertex[] => {
    const from = pts[pts.length - 1]!;
    return [...pts.slice(0, -1), arcs ? { ...from, bulge: tangentBulge(from, heading(), q) } : { x: from.x, y: from.y }, q];
  };
  for (;;) {
    const p = yield* askPoint(arcs ? 'Koniec łuku' : 'Następny punkt', {
      base: pts[pts.length - 1]!,
      keywords: [
        arcs ? { key: 'L', label: 'Linia' } : { key: 'K', label: 'Łuk' },
        ...(pts.length > 2 ? [{ key: 'Z', label: 'Zamknij' }] : []),
        ...(pts.length > 1 ? [{ key: 'C', label: 'Cofnij' }] : []),
      ],
      preview: (q) => [{ type: 'polyline', pts: extended(q), closed: false }],
    });
    if (p === 'K') { arcs = true; continue; }
    if (p === 'L') { arcs = false; continue; }
    if (p === 'C') { pts.pop(); continue; }
    if (p === 'Z') {
      const done = extended(pts[0]!);
      done.pop();
      ctx.tx.add({ type: 'polyline', pts: done, closed: true });
      return;
    }
    if (p === null) {
      if (pts.length > 1) ctx.tx.add({ type: 'polyline', pts, closed: false });
      return;
    }
    if (typeof p === 'string' || dist(p, pts[pts.length - 1]!) === 0) continue;
    const next = extended(p);
    pts.splice(0, pts.length, ...next);
  }
}

function* drawCircle(ctx: CommandContext): Script {
  const c = yield* askPoint('Środek okręgu', { keywords: [{ key: '2', label: '2 punkty' }, { key: '3', label: '3 punkty' }] });
  if (c === null) return;
  if (c === '2') {
    const a = yield* needPoint('Pierwszy koniec średnicy');
    const two = (b: Vec): Draft => ({ type: 'circle', c: mid(a, b), r: dist(a, b) / 2 });
    const b = yield* needPoint('Drugi koniec średnicy', { base: a, preview: (q) => [two(q)] });
    if (dist(a, b) > 0) ctx.tx.add(two(b));
    return;
  }
  if (c === '3') {
    const a = yield* needPoint('Pierwszy punkt');
    const b = yield* needPoint('Drugi punkt', { base: a, preview: (q) => [line(a, q)] });
    const three = (d: Vec): Draft[] => { const k = circleFrom3(a, b, d); return k ? [{ type: 'circle', ...k }] : []; };
    const d = yield* needPoint('Trzeci punkt', { base: b, preview: three });
    const out = three(d);
    if (out.length) ctx.tx.addMany(out); else ctx.print('Punkty leżą na jednej prostej');
    return;
  }
  if (typeof c === 'string') return;
  const last = ctx.vars['radius'] as number | undefined;
  let r = yield* askNumber('Promień', {
    base: c, positive: true, keywords: [{ key: 'D', label: 'Średnica' }], ...(last && { def: last }),
    preview: (n) => [{ type: 'circle', c, r: n }],
  });
  if (r === 'D') {
    const d = yield* askNumber('Średnica', { base: c, positive: true, preview: (n) => [{ type: 'circle', c, r: n / 2 }] });
    r = typeof d === 'number' ? d / 2 : null;
  }
  if (typeof r !== 'number' || r <= 0) return;
  ctx.vars['radius'] = r;
  ctx.tx.add({ type: 'circle', c, r });
}

function* drawArc(ctx: CommandContext): Script {
  const a = yield* askPoint('Początek łuku', { keywords: [{ key: 'S', label: 'Od środka' }] });
  if (a === null) return;
  if (a === 'S') {
    const c = yield* needPoint('Środek łuku');
    const s = yield* needPoint('Początek łuku', { base: c, preview: (q) => [line(c, q)] });
    const r = dist(c, s);
    const a0 = angleOf(sub(s, c));
    const make = (q: Vec): Draft => ({ type: 'arc', c, r, a0: normAngle(a0), a1: normAngle(angleOf(sub(q, c))) });
    const e = yield* needPoint('Koniec łuku (przeciwnie do ruchu wskazówek)', { base: c, preview: (q) => [make(q), line(c, q)] });
    if (r > 0) ctx.tx.add(make(e));
    return;
  }
  if (typeof a === 'string') return;
  const b = yield* needPoint('Punkt na łuku', { base: a, preview: (q) => [line(a, q)] });
  const make = (q: Vec): Draft[] => {
    const k = arcFrom3(a, b, q);
    if (!k) return [];
    const s = k.sweep > 0 ? k.a0 : k.a0 + k.sweep;
    return [{ type: 'arc', c: k.c, r: k.r, a0: normAngle(s), a1: normAngle(s + Math.abs(k.sweep)) }];
  };
  const e = yield* needPoint('Koniec łuku', { base: b, preview: make });
  const out = make(e);
  if (out.length) ctx.tx.addMany(out); else ctx.print('Punkty leżą na jednej prostej');
}

function* drawRectangle(ctx: CommandContext): Script {
  const a = yield* needPoint('Pierwszy narożnik');
  const make = (b: Vec): Draft => ({ type: 'polyline', closed: true, pts: [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }] });
  const b = yield* askPoint('Przeciwny narożnik', { box: a, base: a, keywords: [{ key: 'W', label: 'Wymiary' }], preview: (q) => [make(q)] });
  if (b === 'W') {
    const w = yield* askNumber('Szerokość');
    if (typeof w !== 'number' || w === 0) return;
    const h = yield* askNumber('Wysokość', { def: w });
    if (typeof h === 'number' && h !== 0) ctx.tx.add(make(add(a, { x: w, y: h })));
    return;
  }
  if (!b || typeof b === 'string') return;
  if (a.x === b.x || a.y === b.y) ctx.print('Prostokąt ma zerowe pole');
  else ctx.tx.add(make(b));
}

function* drawPolygon(ctx: CommandContext): Script {
  const n = yield* askNumber('Liczba boków', { def: (ctx.vars['sides'] as number) ?? 6, positive: true });
  if (typeof n !== 'number') return;
  const k = Math.min(1024, Math.max(3, Math.round(n)));
  ctx.vars['sides'] = k;
  const c = yield* needPoint('Środek wielokąta');
  let outer = false;
  const make = (q: Vec): Draft => {
    const r = outer ? dist(c, q) / Math.cos(Math.PI / k) : dist(c, q);
    const a = angleOf(sub(q, c)) + (outer ? Math.PI / k : 0);
    return { type: 'polyline', closed: true, pts: Array.from({ length: k }, (_, i) => polar(c, a + (TAU * i) / k, r)) };
  };
  for (;;) {
    const p: Vec | string | null = yield* askPoint(outer ? 'Środek boku' : 'Wierzchołek', {
      base: c, preview: (q) => [make(q)],
      keywords: [outer ? { key: 'W', label: 'Wpisany w okrąg' } : { key: 'O', label: 'Opisany na okręgu' }],
    });
    if (p === 'O' || p === 'W') { outer = p === 'O'; continue; }
    if (p && typeof p !== 'string' && dist(p, c) > 0) ctx.tx.add(make(p));
    return;
  }
}

function* drawEllipse(ctx: CommandContext): Script {
  const c = yield* needPoint('Środek elipsy');
  const e = yield* needPoint('Koniec pierwszej osi', { base: c, preview: (q) => [line(c, q)] });
  const axis = sub(e, c);
  const l = dist(e, c);
  if (l === 0) return;
  const make = (h: number): Draft => (h <= l
    ? { type: 'ellipse', c, major: axis, ratio: Math.max(h / l, 1e-6), t0: 0, t1: TAU }
    : { type: 'ellipse', c, major: mul(perp(axis), h / l), ratio: l / h, t0: 0, t1: TAU });
  const h = yield* askNumber('Długość drugiej półosi', { base: c, positive: true, preview: (n) => [make(n)] });
  if (typeof h === 'number' && h > 0) ctx.tx.add(make(h));
}

function* drawPoint(ctx: CommandContext): Script {
  for (;;) {
    const p = yield* askPoint('Położenie punktu');
    if (!p || typeof p === 'string') return;
    ctx.tx.add({ type: 'point', p });
  }
}

function* drawText(ctx: CommandContext): Script {
  let ha: 'left' | 'center' | 'right' = 'left';
  let p: Vec;
  for (;;) {
    const a: Vec | string | null = yield* askPoint(`Punkt wstawienia tekstu (${{ left: 'do lewej', center: 'do środka', right: 'do prawej' }[ha]})`, {
      keywords: [{ key: 'L', label: 'Do lewej' }, { key: 'S', label: 'Do środka' }, { key: 'P', label: 'Do prawej' }],
    });
    if (a === null) return;
    if (typeof a !== 'string') { p = a; break; }
    ha = a === 'L' ? 'left' : a === 'S' ? 'center' : 'right';
  }
  const u = paperUnit(ctx.doc.settings);
  const h = yield* askNumber('Wysokość tekstu', { base: p, positive: true, def: ((ctx.vars['textPaper'] as number) ?? ctx.doc.settings.dimText) * u });
  if (typeof h !== 'number' || h <= 0) return;
  ctx.vars['textPaper'] = h / u;
  const rot = yield* askNumber('Kąt obrotu w stopniach', { base: p, angle: true, def: 0 });
  if (typeof rot !== 'number') return;
  const s = yield* askText('Treść (\\P zaczyna nowy wiersz)');
  if (s?.trim()) ctx.tx.add({ type: 'text', p, h, rot, ha, va: 'base', text: s.replace(/\\P/g, '\n') });
}

function* drawHatch(ctx: CommandContext): Script {
  const { doc, view, vars } = ctx;
  const u = paperUnit(doc.settings);
  const style = (): Pick<HatchEnt, 'pattern' | 'scale' | 'angle'> => ({
    pattern: (vars['hatch'] as string) ?? 'ANSI31',
    scale: ((vars['hatchScale'] as number) ?? 1) * u,
    angle: (vars['hatchAngle'] as number) ?? 0,
  });
  for (;;) {
    const { pattern } = style();
    const linked = vars['hatchLinked'] !== 0;
    const p = yield* askPoint(`Punkt wewnątrz obszaru (${HATCHES[pattern]!.label}${linked ? '' : ', bez powiązania'})`, {
      noSnap: true,
      keywords: [{ key: 'W', label: 'Wzór' }, { key: 'S', label: 'Skala' }, { key: 'K', label: 'Kąt' }, { key: 'O', label: 'Obiekty' }, { key: 'P', label: linked ? 'Powiązane: tak' : 'Powiązane: nie' }],
    });
    if (p === null) return;
    if (p === 'P') { vars['hatchLinked'] = linked ? 0 : 1; continue; }
    if (p === 'W') {
      const names = Object.keys(HATCHES);
      const a = yield { kind: 'text', prompt: 'Wzór kreskowania', def: pattern, keywords: names.map((n) => ({ key: n, label: HATCHES[n]!.label })) };
      const name = (a.t === 'key' ? a.key : a.t === 'text' ? a.s : pattern).toUpperCase();
      if (HATCHES[name]) vars['hatch'] = name; else ctx.print(`Nie ma wzoru ${name}`);
    } else if (p === 'S') {
      const n = yield* askNumber('Skala wzoru', { def: (vars['hatchScale'] as number) ?? 1, positive: true });
      if (typeof n === 'number') vars['hatchScale'] = n;
    } else if (p === 'K') {
      const n = yield* askNumber('Kąt wzoru w stopniach', { def: (vars['hatchAngle'] as number) ?? 0, angle: true });
      if (typeof n === 'number') vars['hatchAngle'] = n;
    } else if (p === 'O') {
      ctx.selection.clear();
      const picked = yield* askObjects(ctx, 'Wybierz zamknięte obiekty i naciśnij Enter');
      let n = 0;
      for (const e of picked) {
        if (e.type === 'polyline' && e.closed) { ctx.tx.add({ type: 'hatch', loops: [{ pts: e.pts, closed: true }], ...style(), ...(linked && { assoc: [e.id] }) }); n++; }
        else if (e.type === 'circle') {
          const b = bulgeOf(Math.PI);
          ctx.tx.add({ type: 'hatch', loops: [{ closed: true, pts: [{ ...polar(e.c, 0, e.r), bulge: b }, { ...polar(e.c, Math.PI, e.r), bulge: b }] }], ...style(), ...(linked && { assoc: [e.id] }) });
          n++;
        }
      }
      ctx.print(n ? `Zakreskowano obiekty: ${n}` : 'Zaznacz okręgi lub zamknięte polilinie');
      ctx.selection.clear();
    } else if (typeof p !== 'string') {
      const near = doc.search(view.box()).filter((e) => doc.isVisible(e) && canBound(e));
      if (near.length > 6000) { ctx.print('Za dużo obiektów w widoku. Przybliż obszar i spróbuj ponownie'); continue; }
      const found = outlineAt(near, doc, p);
      if (found) ctx.tx.add({ type: 'hatch', loops: found.loops, ...style(), ...(linked && { assoc: found.ids }) });
      else ctx.print('Nie znaleziono zamkniętego obszaru wokół tego punktu');
    }
  }
}

// ── Wymiary ─────────────────────────────────────────────────────────────────

/**
 * Mnożnik, który zamienia milimetry papieru na wielkość obiektu. W modelu niepotrzebny (pusty obiekt),
 * a null oznacza, że punkty nie leżą na jednym rzucie i nie ma czego mierzyć.
 */
function dimScale(ctx: CommandContext, pts: readonly Vec[]): { factor?: number; skip?: Vec } | null {
  const { doc } = ctx;
  if (!doc.layout) return {};
  const view = viewUnder(doc, pts);
  if (!view) { ctx.print('Oba punkty muszą leżeć na tym samym rzucie brył'); return null; }
  if (view.look === 'iso') { ctx.print('Na izometrii długości są skrócone. Zwymiaruj rzut z przodu, z góry albo z boku'); return null; }
  const map = doc.views.map(view);
  const skip = pts.length === 2 ? skipOf(pts[0]!, pts[1]!, map) : null;
  return { factor: view.scale / UNIT_MM[doc.modelSettings.units], ...(skip && { skip }) };
}

/** Krzywa rzutu lub bryły najbliżej wskazania. */
function curveAt(ctx: CommandContext, e: Entity, p: Vec, t: 'arc' | 'seg'): Curve | null {
  const all = e.type === 'view' ? [...ctx.doc.views.lines(e).visible, ...ctx.doc.views.lines(e).hidden] : curvesOf(e, ctx.doc);
  return all.filter((c) => c.t === t).reduce<Curve | null>((a, c) => (a && distanceTo(a, p) <= distanceTo(c, p) ? a : c), null);
}

function dimLinear(kind: 'linear' | 'aligned') {
  return function* (ctx: CommandContext): Script {
    const a = yield* askPoint('Początek pierwszej linii pomocniczej');
    if (!a || typeof a === 'string') return;
    const b = yield* needPoint('Początek drugiej linii pomocniczej', { base: a, preview: (q) => [line(a, q)] });
    if (dist(a, b) === 0) return;
    const scale = dimScale(ctx, [a, b]);
    if (!scale) return;
    const make = (at: Vec): Draft => ({ type: 'dim', kind, a, b, at, ...scale, ...(kind === 'linear' && { angle: linearAngle(a, b, at) }) });
    const at = yield* needPoint('Położenie linii wymiarowej', { preview: (q) => [make(q)] });
    ctx.tx.add(linkedDim(ctx, make(at)));
  };
}

/** Wymiar połówkowy: w półprzekroju widać tylko jedną krawędź otworu, więc druga strzałka zastąpiona jest osią. */
function* dimHalf(ctx: CommandContext): Script {
  const { doc } = ctx;
  const a = yield* askPoint('Krawędź po jednej stronie osi');
  if (!a || typeof a === 'string') return;
  const view = doc.layout ? viewUnder(doc, [a]) : null;
  const axis = view && doc.views.half(view);
  let b: Vec;
  if (axis) {
    const map = doc.views.map(view);
    b = map.toPaper({ ...map.toPlane(a), [axis.axis]: axis.at });
  } else b = yield* needPoint('Punkt na osi symetrii', { base: a, preview: (q) => [line(a, q)] });
  if (dist(a, b) < 1e-9) { ctx.print('Krawędź leży na osi, więc nie ma czego mierzyć'); return; }
  const scale = dimScale(ctx, [a, b]);
  if (!scale) return;
  // W poprzek osi obrotu mierzy się średnicę.
  let round = !!axis?.round;
  for (;;) {
    const make = (at: Vec): Draft => ({ type: 'dim', kind: 'linear', a, b, at, half: true, ...scale, angle: axis ? (axis.axis === 'x' ? 0 : Math.PI / 2) : linearAngle(a, b, at), ...(round && { text: 'Ø<>' }) });
    const at: Vec | string | null = yield* askPoint('Położenie linii wymiarowej', { preview: (q) => [make(q)], keywords: [{ key: 'S', label: round ? 'Bez znaku Ø' : 'Znak Ø' }] });
    if (at === null) return;
    if (typeof at === 'string') { round = !round; continue; }
    ctx.tx.add(linkedDim(ctx, make(at)));
    return;
  }
}

function dimRound(kind: 'radius' | 'diameter') {
  return function* (ctx: CommandContext): Script {
    const hit = yield* askEntity('Wskaż okrąg lub łuk', { accept: (e) => ['circle', 'arc', 'view', 'solid'].includes(e.type) });
    if (!hit || typeof hit === 'string') return;
    const round = curveAt(ctx, hit.e, hit.p, 'arc');
    if (round?.t !== 'arc') { ctx.print('W tym miejscu nie ma okręgu ani łuku'); return; }
    const { c, r } = round;
    const scale = dimScale(ctx, [c]);
    if (!scale) return;
    const curve = isFull(round) ? null : round;
    const make = (at: Vec): Draft => ({ type: 'dim', kind, a: c, b: roundTip(c, r, curve, at), at, ...scale });
    const at = yield* needPoint('Położenie wymiaru', { preview: (q) => [make(q)] });
    if (dist(at, c) > 0) ctx.tx.add(linkedDim(ctx, make(at)));
  };
}

function* dimAngular(ctx: CommandContext): Script {
  const accept = (e: { type: string }) => ['line', 'view', 'solid'].includes(e.type);
  const first = yield* askEntity('Wskaż pierwszą linię', { accept });
  if (!first || typeof first === 'string') return;
  const second = yield* askEntity('Wskaż drugą linię', { accept });
  if (!second || typeof second === 'string') return;
  const [p, q] = [first, second].map((h) => curveAt(ctx, h.e, h.p, 'seg'));
  if (p?.t !== 'seg' || q?.t !== 'seg') { ctx.print('W tym miejscu nie ma prostej krawędzi'); return; }
  if (!dimScale(ctx, [first.p, second.p])) return;
  const d1 = sub(p.b, p.a);
  const d2 = sub(q.b, q.a);
  const k = cross(d1, d2);
  if (Math.abs(k) < 1e-12 * Math.max(1, dot(d1, d1), dot(d2, d2))) { ctx.print('Linie są równoległe'); return; }
  const c = add(p.a, mul(d1, cross(sub(q.a, p.a), d2) / k));
  // Punkt na ramieniu po stronie wskazania; położenie łuku wybiera jeden z czterech kątów.
  const make = (at: Vec): Draft => {
    const w = sub(at, c);
    // Rozkład kierunku kursora na oba ramiona daje znak każdego z nich.
    const s1 = Math.sign(cross(w, d2) / k) || 1;
    const s2 = Math.sign(cross(d1, w) / k) || 1;
    const far = (u: Vec, s: number, l: { a: Vec; b: Vec }) => {
      const dir = mul(norm(u), s);
      const t = Math.max(dot(sub(l.a, c), dir), dot(sub(l.b, c), dir));
      return add(c, mul(dir, t > 1e-9 ? t : 1e-3));
    };
    return { type: 'dim', kind: 'angular', c, a: far(d1, s1, p), b: far(d2, s2, q), at };
  };
  const at = yield* needPoint('Położenie łuku wymiarowego', { preview: (m) => [make(m)] });
  if (dist(at, c) > 0) ctx.tx.add(linkedDim(ctx, make(at)));
}

/** Nowy wymiar od razu wiąże się z obiektami, na których stoją jego punkty. */
const linkedDim = (ctx: CommandContext, d: Draft): Draft => (d.type === 'dim' ? linked(ctx.doc, d) : d);

/** Powiązanie wymiarów, które go nie mają, np. wczytanych z DXF. */
function* attachDims(ctx: CommandContext): Script {
  const list = (yield* askObjects(ctx, 'Wybierz wymiary i odnośniki do powiązania')).filter((e): e is DimEnt | LeaderEnt => (e.type === 'dim' || e.type === 'leader') && ctx.doc.isEditable(e));
  if (!list.length) { ctx.print('Nie wybrano wymiarów ani odnośników'); return; }
  let done = 0;
  for (const d of list) { const next = d.type === 'leader' ? linkedLeader(ctx.doc, d) : linked(ctx.doc, d); if (next !== d) { ctx.tx.replace(next); done++; } }
  ctx.print(`Powiązano: ${done} z ${list.length}${done < list.length ? '. Pozostałe nie stoją na żadnym obiekcie' : ''}`);
}

/** Na arkuszu wymiaruje się rzuty brył; cała reszta mierzyłaby papier, a nie obiekt. */
const measurable = (run: CommandDef['run']): CommandDef['run'] => function* (ctx) {
  if (ctx.doc.layout && !viewsOf(ctx.doc, ctx.doc.active).length) { ctx.print('Na arkuszu można wymiarować tylko rzuty brył. Rysunek zwymiaruj w zakładce Model'); return; }
  yield* run(ctx);
};

/** Nowy rzut na arkuszu: dwa narożniki, skala dobrana do całego modelu. */
function* addViewport(ctx: CommandContext): Script {
  const { doc } = ctx;
  if (!doc.layout) { ctx.print('Rzuty wstawia się na arkuszu. Wybierz jego zakładkę albo dodaj nowy arkusz'); return; }
  const make = (a: Vec, b: Vec) => {
    const rect = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
    return rect.w < 1 || rect.h < 1 ? null : viewportDraft(rect, fitModel(doc, rect));
  };
  const a = yield* needPoint('Pierwszy narożnik rzutu');
  const b = yield* needPoint('Przeciwny narożnik', { base: a, box: a, preview: (q) => { const d = make(a, q); return d ? [d] : []; } });
  const d = make(a, b);
  if (!d) { ctx.print('Rzut jest za mały'); return; }
  const e = ctx.tx.add(d);
  ctx.selection.replace([e.id]);
  ctx.print(`Rzut w skali ${scaleLabel(d.scale)}. Skalę i warstwy zmienisz w panelu, a widok po dwukliku w rzut`);
}

export const DRAW: readonly CommandDef[] = [
  { name: 'LINE', label: 'Linia', aliases: ['L', 'LINIA'], run: drawLine, keepOnCancel: true },
  { name: 'PLINE', label: 'Polilinia', aliases: ['PL', 'POLILINIA'], run: drawPolyline },
  { name: 'CIRCLE', label: 'Okrąg', aliases: ['C', 'OKRAG', 'OKRĄG'], run: drawCircle },
  { name: 'ARC', label: 'Łuk', aliases: ['A', 'LUK', 'ŁUK'], run: drawArc },
  { name: 'RECTANG', label: 'Prostokąt', aliases: ['REC', 'PROSTOKAT', 'PROSTOKĄT'], run: drawRectangle },
  { name: 'POLYGON', label: 'Wielokąt', aliases: ['POL', 'WIELOKAT', 'WIELOKĄT'], run: drawPolygon },
  { name: 'ELLIPSE', label: 'Elipsa', aliases: ['EL', 'ELIPSA'], run: drawEllipse },
  { name: 'POINT', label: 'Punkt', aliases: ['PO', 'PUNKT'], run: drawPoint, keepOnCancel: true },
  { name: 'HATCH', label: 'Kreskowanie', aliases: ['H', 'KRESKOWANIE'], run: drawHatch, keepOnCancel: true },
  { name: 'TEXT', label: 'Tekst', aliases: ['T', 'DT', 'TEKST'], run: drawText },
  { name: 'DIMLINEAR', label: 'Wymiar liniowy', aliases: ['DLI', 'DIM', 'WYMIAR'], run: measurable(dimLinear('linear')) },
  { name: 'DIMALIGNED', label: 'Wymiar dopasowany', aliases: ['DAL'], run: measurable(dimLinear('aligned')) },
  { name: 'DIMRADIUS', label: 'Wymiar promienia', aliases: ['DRA', 'PROMIEN'], run: measurable(dimRound('radius')) },
  { name: 'DIMDIAMETER', label: 'Wymiar średnicy', aliases: ['DDI', 'SREDNICA'], run: measurable(dimRound('diameter')) },
  { name: 'DIMHALF', label: 'Wymiar połówkowy', aliases: ['WYMIARPOL', 'WYMIARPÓŁ', 'DPL'], run: measurable(dimHalf) },
  { name: 'DIMANGULAR', label: 'Wymiar kąta', aliases: ['DAN', 'KAT'], run: measurable(dimAngular) },
  { name: 'DIMREASSOCIATE', label: 'Powiąż wymiary i odnośniki', aliases: ['DRE', 'POWIAZ', 'POWIĄŻ'], run: attachDims },
  { name: 'MVIEW', label: 'Dodaj rzut', aliases: ['MV', 'RZUT'], run: addViewport },
];
