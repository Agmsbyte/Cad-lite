import { SPREAD, arrange, shrink } from '../document/arrange';
import { centred, detailScale } from '../document/detail';
import { GAP, setBreaks, turnBreaks, withBreak } from '../document/breaks';
import { holeIn, ovalWave, setCutouts, smooth } from '../document/cutout';
import { formatNumber } from '../document/dimension';
import { describeHole } from '../document/features';
import { setHalf, usual } from '../document/half';
import { type LookName, LOOKS, dot3, frameOf, project, unproject } from '../document/looks';
import { paperArea, scaleLabel } from '../document/layout';
import { hiddenOn, sectionMark } from '../document/projection';
import { type Cutout, type Draft, type Entity, type Feature, type Half, UNIT_MM, type ViewEnt } from '../document/types';
import { boxMiddle, inAxis, sectionDraft, sectionName, sideOf, viewDraft, viewSet, viewSize, viewUnder, viewsOf } from '../document/viewSet';
import { type Vec, add, dist, mul, norm, sub, v } from '../geometry/vec';
import { boxOf } from '../geometry/bbox';
import { insideLoops } from '../geometry/clip';
import { type Answer, type Ask, type CommandContext, type CommandDef, type Script, askEntity, askNumber, askPoint, needPoint } from '../interaction/command';

const KEYS: [string, LookName, string][] = [['P', 'front', 'Przód'], ['G', 'top', 'Góra'], ['L', 'left', 'Lewa'], ['R', 'right', 'Prawa'], ['T', 'back', 'Tył'], ['D', 'bottom', 'Dół'], ['I', 'iso', 'Izometria']];
/** Tyle milimetrów od osi istniejącego rzutu wystarczy, żeby nowy ustawił się z nim w jednej linii. */
const ALIGN = 7;

/** Rzuty brył. Z modelu powstaje nowy arkusz z kompletem, a na arkuszu wstawia się je po kolei. */
function* viewBase(ctx: CommandContext): Script {
  const { doc } = ctx;
  if (!doc.layout) { ctx.ui('views'); return; }
  const box = doc.views.box(null);
  if (!box) { ctx.print('Model nie ma brył, które da się rzutować. Utwórz bryłę albo wczytaj ją ze STEP'); return; }
  const area = paperArea(doc.layout.width, doc.layout.height, doc.layout.frame);
  const old = viewsOf(doc, doc.active);
  const base = old.find((e) => e.look !== 'iso' && !e.detail && !e.section?.profile);
  // Wspólny punkt odniesienia trzyma nowe rzuty w linii ze starymi, nawet gdy bryła od tamtej pory urosła.
  const o = base?.o ?? boxMiddle(box);
  let scale = base?.scale ?? viewSet(doc, area, null)[0]!.scale;
  let look: LookName = base ? 'top' : 'front';
  const near = (p: Vec): Vec => {
    if (look === 'iso') return p;
    const pull = (k: 'x' | 'y') => viewsOf(doc, doc.active).filter((e) => e.look !== 'iso' && !e.detail && !e.section?.profile).map((e) => e.p[k]).find((c) => Math.abs(c - p[k]) < ALIGN) ?? p[k];
    return v(pull('x'), pull('y'));
  };
  const frame = (q: Vec): Draft[] => {
    const p = near(q);
    const k = UNIT_MM[doc.modelSettings.units] / scale;
    const s = viewSize(LOOKS[look], box);
    const [w, h] = [(s.w * k) / 2, (s.h * k) / 2];
    return [{ type: 'polyline', closed: true, pts: [v(p.x - w, p.y - h), v(p.x + w, p.y - h), v(p.x + w, p.y + h), v(p.x - w, p.y + h)] }];
  };
  for (;;) {
    const p: Vec | string | null = yield* askPoint(`Środek rzutu: ${LOOKS[look].label.toLowerCase()}, skala ${scaleLabel(scale)}`, {
      noSnap: true, preview: frame,
      keywords: [...KEYS.map(([key, , label]) => ({ key, label })), { key: 'S', label: 'Skala' }, ...(old.length ? [] : [{ key: 'K', label: 'Komplet' }])],
    });
    if (p === null) return;
    if (p === 'S') { const n = yield* askNumber('Mianownik skali (2 = 1:2, 0,5 = 2:1)', { def: scale, positive: true }); if (typeof n === 'number') scale = n; continue; }
    if (p === 'K') { ctx.tx.addMany(viewSet(doc, area, null)); return; }
    if (typeof p === 'string') { look = KEYS.find(([key]) => key === p)?.[1] ?? look; continue; }
    const d = viewDraft(look, near(p), o, scale, null);
    // Nowy rzut w osi przerwanego przerywa się w tych samych miejscach, bo inaczej nie stałby z nim równo.
    const breaks = look === 'iso' ? [] : (['x', 'y'] as const).flatMap((axis) => {
      const mate = viewsOf(doc, doc.active).find((e) => !e.detail && e.scale === scale && Math.abs(e.p[axis] - d.p[axis]) < 1e-6 && e.breaks?.some((z) => z.axis === axis));
      return mate ? turnBreaks(frameOf(mate), LOOKS[look], mate.breaks!.filter((z) => z.axis === axis)) : [];
    });
    ctx.tx.add({ ...d, ...(breaks.length && { breaks }) });
  }
}

/** Przekrój: rzut macierzysty, linia cięcia i miejsce na arkuszu. Kierunek patrzenia wskazuje strona, po której przekrój staje. */
function* sectionView(ctx: CommandContext): Script {
  const { doc } = ctx;
  const plain = (e: Entity): e is ViewEnt => e.type === 'view' && e.look !== 'iso' && !e.section && !e.detail;
  if (!doc.layout || !viewsOf(doc, doc.active).some(plain)) { ctx.print('Przekrój prowadzi się przez rzut brył na arkuszu. Wstaw go komendą RZUTY'); return; }
  const chosen = ctx.selection.entities.filter(plain);
  let parent = chosen.length === 1 ? chosen[0]! : null;
  if (!parent) {
    const hit = yield* askEntity('Rzut, przez który przejdzie przekrój', { accept: plain });
    if (!hit || typeof hit === 'string' || !plain(hit.e)) return;
    parent = hit.e;
  }
  ctx.selection.clear();
  const on = parent;
  const body = doc.views.lines(on).body;
  const a = yield* needPoint('Punkt, przez który przechodzi przekrój');
  const whole = (b: Vec): Draft[] => {
    const d = norm(sub(b, a));
    const far = body.maxX - body.minX + body.maxY - body.minY;
    return dist(a, b) > 0 ? [{ type: 'line', a: sub(a, mul(d, far)), b: add(a, mul(d, far)) }] : [];
  };
  const second: Vec | string | null = yield* askPoint('Drugi punkt linii przekroju', { base: a, preview: whole, keywords: [{ key: 'H', label: 'Pozioma' }, { key: 'V', label: 'Pionowa' }] });
  if (second === null) return;
  const b = second === 'H' ? add(a, v(1, 0)) : typeof second === 'string' ? add(a, v(0, 1)) : second;
  if (dist(a, b) === 0) return;

  const name = sectionName(doc);
  let turned = false;
  const make = (p: Vec) => { const n = sideOf(a, b, p); return sectionDraft(doc, on, a, turned ? mul(n, -1) : n, p, name); };
  if (!make(add(a, v(b.y - a.y, a.x - b.x)))) { ctx.print('Linia przekroju nie przechodzi przez bryłę'); return; }
  const mm = UNIT_MM[doc.modelSettings.units];
  const box = doc.views.box(on.sources)!;
  const preview = (q: Vec): Draft[] => {
    const d = make(q);
    if (!d) return [];
    const s = viewSize(d.section!, box);
    const [w, h] = [(s.w * mm) / d.scale / 2, (s.h * mm) / d.scale / 2];
    return [{ type: 'polyline', closed: true, pts: [v(d.p.x - w, d.p.y - h), v(d.p.x + w, d.p.y - h), v(d.p.x + w, d.p.y + h), v(d.p.x - w, d.p.y + h)] }, ...(sectionMark(on, d, doc.views.map(on), body)?.drafts ?? [])];
  };
  for (;;) {
    const p: Vec | string | null = yield* askPoint(`Położenie przekroju ${name}–${name}`, { noSnap: true, preview, keywords: [{ key: 'O', label: 'Odwróć kierunek' }] });
    if (p === null) return;
    if (p === 'O') { turned = !turned; continue; }
    if (typeof p === 'string') continue;
    const d = make(p);
    if (d) ctx.tx.add(d);
    return;
  }
}

/** Szczegół: środek i promień kółka na rzucie, potem miejsce powiększenia. */
function* detailView(ctx: CommandContext): Script {
  const { doc } = ctx;
  if (!doc.layout || !viewsOf(doc, doc.active).length) { ctx.print('Szczegół wycina się z rzutu brył. Otwórz arkusz z rzutami'); return; }
  let c: Vec;
  let on: ViewEnt;
  for (;;) {
    const p = yield* askPoint('Środek szczegółu na rzucie', { edge: true });
    if (!p || typeof p === 'string') return;
    const hit = viewUnder(doc, [p]);
    if (hit && !hit.detail) { c = p; on = hit; break; }
    ctx.print(hit ? 'Szczegółu nie wycina się z innego szczegółu. Wskaż rzut' : 'W tym miejscu nie ma rzutu brył');
  }
  const mm = UNIT_MM[doc.modelSettings.units];
  const radius = yield* askNumber('Promień kółka', { base: c, positive: true, noSnap: true, preview: (r) => (r > 0 ? [{ type: 'circle', c, r }] : []) });
  if (typeof radius !== 'number') return;
  let scale = detailScale(on.scale, radius);
  const name = sectionName(doc);
  const make = (p: Vec): Draft & { type: 'view' } => centred(doc, {
    type: 'view', look: on.look, p, o: on.o, scale, sources: on.sources, hidden: on.hidden, axes: on.axes, ...(on.section && { section: on.section }), ...(on.half && { half: on.half }), ...(on.cutouts && { cutouts: on.cutouts }),
    detail: { name, parent: on.id, r: (radius * on.scale) / mm },
  } as ViewEnt, c);
  const heavy = doc.views.lines(on).visible.length > 1500;
  for (;;) {
    const p: Vec | string | null = yield* askPoint(`Położenie szczegółu ${name}, skala ${scaleLabel(scale)}`, {
      noSnap: true, keywords: [{ key: 'S', label: 'Skala' }], preview: (q) => (heavy ? [{ type: 'circle', c: q, r: (radius * on.scale) / scale }] : [make(q)]),
    });
    if (p === null) return;
    if (p === 'S') { const n = yield* askNumber('Mianownik skali (0,5 = 2:1, 0,2 = 5:1)', { def: scale, positive: true }); if (typeof n === 'number') scale = n; continue; }
    if (typeof p === 'string') continue;
    ctx.tx.add(make(p));
    return;
  }
}

/** Półprzekrój: rzut dzieli się na osi, a jego druga połowa pokazuje wnętrze. */
function* halfView(ctx: CommandContext): Script {
  const { doc } = ctx;
  const plain = (e: Entity | undefined): e is ViewEnt => e?.type === 'view' && e.look !== 'iso' && !e.section && !e.detail;
  if (!doc.layout || !viewsOf(doc, doc.active).some(plain)) { ctx.print('Półprzekrój robi się z rzutu brył na arkuszu. Wstaw go komendą RZUTY'); return; }
  const chosen = ctx.selection.entities.filter(plain);
  let view = chosen.length === 1 ? chosen[0]! : null;
  while (!view) {
    const hit = yield* askEntity('Rzut, który stanie się półprzekrojem', { accept: plain });
    if (!hit || typeof hit === 'string') return;
    if (plain(hit.e)) view = hit.e;
  }
  const e = view;
  if (!doc.isEditable(e)) { ctx.print('Warstwa tego rzutu jest zablokowana'); return; }
  const extent = doc.views.extent(e);
  const { from } = doc.views.state(e);
  if (!extent || !from) { ctx.print('Ten rzut nie ma jeszcze linii. Poczekaj, aż się przeliczy'); return; }
  const mid = (k: 'x' | 'y') => { const line = doc.views.half(e); return line?.axis === k && e.half?.at === undefined ? line.at : k === 'x' ? (extent.minX + extent.maxX) / 2 : (extent.minY + extent.maxY) / 2; };
  const size = Math.max(extent.maxX - extent.minX, extent.maxY - extent.minY);
  const close = (a: number, b: number) => Math.abs(a - b) < size * 1e-3;
  // Bryła obrotowa leżąca na boku ma oś poziomą, pozostałym zostaje pionowa.
  const shaft = from.axes.some((c) => c.t === 'seg' && close(c.a.y, mid('y')) && close(c.b.y, mid('y')) && Math.abs(c.a.x - c.b.x) > (extent.maxX - extent.minX) * 0.6);
  let axis: Half['axis'] = e.half?.axis ?? (shaft ? 'y' : 'x');
  let side = e.half?.side ?? usual(axis);
  let depth = e.half?.depth;
  const map = doc.views.map(e);
  const { body } = doc.views.lines(e);
  const shape = (s: number | undefined): Draft[] => {
    const at = map.toPaper(v(s ?? mid('x'), s ?? mid('y')))[axis];
    const [a, b] = axis === 'x' ? [v(at, body.minY - 4), v(at, body.maxY + 4)] : [v(body.minX - 4, at), v(body.maxX + 4, at)];
    const far = side === 1 ? (axis === 'x' ? body.maxX : body.maxY) : axis === 'x' ? body.minX : body.minY;
    const box = axis === 'x' ? [v(at, body.minY), v(far, body.minY), v(far, body.maxY), v(at, body.maxY)] : [v(body.minX, at), v(body.maxX, at), v(body.maxX, far), v(body.minX, far)];
    return [{ type: 'line', a, b, linetype: 'CENTER' }, { type: 'hatch', pattern: 'ANSI31', scale: 1.5, angle: 0, loops: [{ closed: true, pts: box }] }];
  };
  const place = () => (axis === 'x' ? (side === 1 ? 'po prawej' : 'po lewej') : side === 1 ? 'u góry' : 'na dole');
  for (;;) {
    const p: Vec | string | null = yield* askPoint(`Oś ${axis === 'x' ? 'pionowa' : 'pozioma'}, przekrój ${place()}`, {
      def: 'środek', preview: (q) => shape(map.toPlane(q)[axis]),
      keywords: [{ key: 'K', label: axis === 'x' ? 'Pozioma' : 'Pionowa' }, { key: 'S', label: 'Strona' }, { key: 'P', label: 'Płaszczyzna' }, ...(e.half ? [{ key: 'U', label: 'Cały rzut' }] : [])],
    });
    if (p === 'K') { axis = axis === 'x' ? 'y' : 'x'; side = usual(axis); continue; }
    if (p === 'S') { side = side === 1 ? -1 : 1; continue; }
    if (p === 'U') { ctx.tx.replace(setHalf(e, null)); ctx.print('Rzut znów jest cały'); return; }
    if (p === 'P') {
      // Enter bez wskazania wraca do środka bryły.
      depth = (yield* askDepth(ctx, e)) ?? undefined;
      ctx.print(depth === undefined ? 'Płaszczyzna przejdzie przez środek bryły' : 'Płaszczyzna przejdzie przez wskazany punkt');
      continue;
    }
    if (typeof p === 'string') continue;
    const at = p && map.toPlane(p)[axis];
    const [lo, hi] = axis === 'x' ? [extent.minX, extent.maxX] : [extent.minY, extent.maxY];
    if (at !== null && !(at > lo + size * 1e-6 && at < hi - size * 1e-6)) { ctx.print('Oś musi przechodzić przez rzut'); continue; }
    ctx.tx.replace(setHalf(e, { axis, side, ...(at !== null && !close(at, mid(axis)) && { at }), ...(depth !== undefined && { depth }) }));
    const line = at ?? mid(axis);
    const edge = !e.half && from.visible.some((c) => c.t === 'seg' && close(c.a[axis], line) && close(c.b[axis], line) && dist(c.a, c.b) > size * 1e-3);
    ctx.print(['Granicą półprzekroju jest oś', ...(at !== null && !close(at, mid(axis)) ? ['Nie dzieli ona rzutu na połowy, a półprzekrój stosuje się do brył symetrycznych'] : []), ...(edge ? ['Na osi leży krawędź bryły i półprzekrój jej nie pokaże. Lepszy będzie zwykły przekrój'] : [])].join('. '));
    return;
  }
}

/** Przekrój cząstkowy: w falistym obrysie rzut pokazuje wnętrze bryły, a poza nim zostaje widokiem. */
function* cutoutView(ctx: CommandContext): Script {
  const { doc } = ctx;
  const plain = (e: ViewEnt) => e.look !== 'iso' && !e.section && !e.detail && doc.isVisible(e);
  const views = doc.layout ? viewsOf(doc, doc.active).filter(plain) : [];
  if (!views.length) { ctx.print('Przekrój cząstkowy robi się na rzucie z przodu, z góry albo z boku. Otwórz arkusz z takim rzutem'); return; }
  const open = views.filter((e) => e.cutouts);
  const oval = (a: Vec, b: Vec): Vec[] => (Math.abs(a.x - b.x) > 1 && Math.abs(a.y - b.y) > 1 ? ovalWave(a, b, 1) : []);
  const line = (pts: readonly Vec[]): Draft[] => (pts.length > 2 ? [{ type: 'polyline', closed: true, pts: smooth(pts) }] : pts.length === 2 ? [{ type: 'line', a: pts[0]!, b: pts[1]! }] : []);

  // Granica w milimetrach arkusza; dopiero potem wiadomo, którego rzutu dotyczy.
  let pts: Vec[];
  for (;;) {
    const a: Vec | string | null = yield* askPoint('Pierwszy narożnik wyrwania', { noSnap: true, keywords: [{ key: 'R', label: 'Rysuj granicę' }, ...(open.length ? [{ key: 'U', label: 'Usuń' }] : [])] });
    if (a === null) return;
    if (a === 'U') {
      const p = yield* askPoint('Przekrój cząstkowy do usunięcia', { noSnap: true });
      if (!p || typeof p === 'string') return;
      for (const e of open) {
        const i = doc.views.cutouts(e).findIndex((c) => insideLoops(doc.views.map(e).toPlane(p), [c.loop]));
        if (i < 0) continue;
        ctx.tx.replace(setCutouts(e, e.cutouts!.filter((_, k) => k !== i)));
        ctx.print('W tym miejscu znów widać powierzchnię');
        return;
      }
      ctx.print('W tym miejscu nie ma przekroju cząstkowego');
      continue;
    }
    if (a === 'R') {
      pts = [];
      for (;;) {
        const q = yield* askPoint(pts.length < 3 ? 'Kolejny punkt granicy' : 'Kolejny punkt granicy, Enter = zamknij', { noSnap: true, preview: (x) => line([...pts, x]) });
        if (q === null || typeof q === 'string') break;
        if (!pts.length || dist(pts[pts.length - 1]!, q) > 0.5) pts.push(q);
      }
      if (pts.length < 3) { ctx.print('Granica potrzebuje co najmniej trzech punktów'); return; }
    } else if (typeof a === 'string') continue; else {
      const b = yield* needPoint('Drugi narożnik', { base: a, noSnap: true, preview: (q) => line(oval(a, q)) });
      pts = oval(a, b);
      if (!pts.length) { ctx.print('Ten obszar jest za mały'); continue; }
    }
    break;
  }
  const loop = smooth(pts);
  const box = boxOf(loop);
  // Rzut, na którym leży największa część obrysu.
  const share = (e: ViewEnt) => { const b = doc.views.lines(e).body; return Math.max(0, Math.min(b.maxX, box.maxX) - Math.max(b.minX, box.minX)) * Math.max(0, Math.min(b.maxY, box.maxY) - Math.max(b.minY, box.minY)); };
  const e = [...views].sort((a, b) => share(b) - share(a))[0]!;
  if (!(share(e) > 0) || !doc.views.extent(e)) { ctx.print('Obrys nie leży na żadnym rzucie, który da się otworzyć. Wskaż miejsce na rzucie z przodu, z góry albo z boku'); return; }
  if (!doc.isEditable(e)) { ctx.print('Warstwa tego rzutu jest zablokowana'); return; }

  const map = doc.views.map(e);
  const frame = frameOf(e);
  const plane = pts.map((p) => map.toPlane(p));
  const hit = holeIn(smooth(plane), frame, doc.views.features(e));
  const say = (f: Feature) => describeHole(f, UNIT_MM[doc.modelSettings.units], doc.modelSettings.comma ? ',' : '.');
  let where: 'hole' | 'middle' | number = hit ? 'hole' : 'middle';
  const place = () => (where === 'hole' ? `przez otwór ${say(hit!.f)}` : where === 'middle' ? 'przez środek bryły' : 'przez wskazany punkt');
  for (;;) {
    const a = yield { kind: 'text', prompt: `Płaszczyzna ${place()}`, def: 'OK', show: line(pts), keywords: [{ key: 'P', label: 'Inna' }, ...(where !== 'middle' ? [{ key: 'S', label: 'Środek' }] : []), ...(hit && where !== 'hole' ? [{ key: 'O', label: 'Otwór' }] : [])] };
    if (a.t === 'enter') break;
    if (a.t !== 'key') continue;
    if (a.key === 'S') where = 'middle';
    if (a.key === 'O') where = 'hole';
    if (a.key === 'P') { const depth = yield* askDepth(ctx, e); if (depth !== null) where = depth; }
  }
  const made: Cutout = { pts: plane, ...(where === 'hole' && { hole: [hit!.owner, hit!.f.id!] as const, from: project(frame, hit!.f.at) }), ...(typeof where === 'number' && { depth: where }) };
  ctx.tx.replace(setCutouts(e, [...(e.cutouts ?? []), made]));
  ctx.print(`Przekrój cząstkowy ${place()}`);
}

/** Płaszczyzna przekroju wskazana na rzucie, na którym widać ją jako linię; liczona w stronę patrzącego na e. */
function* askDepth(ctx: CommandContext, e: ViewEnt): Generator<Ask, number | null, Answer> {
  const { doc } = ctx;
  for (;;) {
    const q = yield* askPoint('Punkt na innym rzucie, przez który przejdzie płaszczyzna');
    if (!q || typeof q === 'string') return null;
    const other = viewUnder(doc, [q]);
    const { back } = frameOf(e);
    if (other && Math.abs(dot3(frameOf(other).back, back)) < 1e-6) return dot3(unproject(frameOf(other), doc.views.map(other).toPlane(q)), back);
    ctx.print('Wskaż punkt na rzucie, na którym płaszczyznę widać jako linię, na przykład z góry albo z boku');
  }
}

/** Widok przerwany: chowa fragment rzutu między dwoma wskazanymi miejscami i zsuwa to, co zostało. */
function* breakView(ctx: CommandContext): Script {
  const { doc, tx } = ctx;
  const fits = (e: Entity): e is ViewEnt => e.type === 'view' && (!!e.section || e.look !== 'iso') && !e.detail && !e.section?.profile;
  if (!doc.layout || !viewsOf(doc, doc.active).some(fits)) { ctx.print('Przerywa się rzut brył na arkuszu. Wstaw go komendą RZUTY'); return; }
  const chosen = ctx.selection.entities.filter(fits);
  let view = chosen.length === 1 ? chosen[0]! : null;
  while (!view) {
    const hit = yield* askEntity('Rzut do przerwania', { accept: fits });
    if (!hit || typeof hit === 'string') return;
    if (fits(hit.e)) view = hit.e;
  }
  const e = view;
  if (!doc.isEditable(e)) { ctx.print('Warstwa tego rzutu jest zablokowana'); return; }
  const extent = doc.views.extent(e);
  if (!extent) { ctx.print('Ten rzut nie ma jeszcze linii. Poczekaj, aż się przeliczy'); return; }
  const { body } = doc.views.lines(e);
  const map = doc.views.map(e);
  let axis: 'x' | 'y' = body.maxX - body.minX >= body.maxY - body.minY ? 'x' : 'y';
  let together = true;
  const across = (p: Vec): Draft => (axis === 'x' ? { type: 'line', a: v(p.x, body.minY - 3), b: v(p.x, body.maxY + 3) } : { type: 'line', a: v(body.minX - 3, p.y), b: v(body.maxX + 3, p.y) });
  for (;;) {
    const mates = inAxis(doc, e, axis);
    const a: Vec | string | null = yield* askPoint(`Początek fragmentu do schowania, ${axis === 'x' ? 'poziomo' : 'pionowo'}`, {
      noSnap: true, preview: (q) => [across(q)],
      keywords: [{ key: 'K', label: axis === 'x' ? 'Pionowo' : 'Poziomo' }, ...(mates.length ? [{ key: 'T', label: together ? 'Tylko ten rzut' : 'Razem z rzutami w osi' }] : []), ...(e.breaks ? [{ key: 'U', label: 'Usuń przerwania' }] : [])],
    });
    if (a === null) return;
    if (a === 'K') { axis = axis === 'x' ? 'y' : 'x'; continue; }
    if (a === 'T') { together = !together; continue; }
    if (a === 'U') {
      tx.replace(setBreaks(e, []));
      if (together) for (const side of ['x', 'y'] as const) if (e.breaks!.some((z) => z.axis === side)) for (const x of inAxis(doc, e, side)) if (x.breaks) tx.replace(setBreaks(x, x.breaks.filter((z) => z.axis !== side)));
      ctx.print('Rzut znów jest cały');
      return;
    }
    if (typeof a === 'string') continue;
    const b = yield* needPoint('Koniec fragmentu', { base: a, noSnap: true, preview: (q) => [across(a), across(q)] });
    const [p, q] = [map.toPlane(a)[axis], map.toPlane(b)[axis]].sort((x, y) => x - y) as [number, number];
    const [lo, hi] = axis === 'x' ? [extent.minX, extent.maxX] : [extent.minY, extent.maxY];
    if (!(p > lo) || !(q < hi)) { ctx.print('Po obu stronach przerwania musi zostać kawałek rzutu'); continue; }
    if ((q - p) * map.k < GAP * 1.5) { ctx.print('Ten fragment jest za krótki, żeby go chować'); continue; }
    const zone = { axis, a: p, b: q };
    const views = [e, ...(together ? mates : [])];
    const lost: string[] = [];
    let blind = 0;
    for (const x of views) {
      const own = turnBreaks(frameOf(e), frameOf(x), [zone])[0];
      if (!own) continue;
      const next = setBreaks(x, withBreak(x.breaks ?? [], own));
      tx.replace(next);
      const after = doc.views.map(next);
      const before = doc.views.map(x);
      for (const id of doc.dependantsOf(doc.active, x.id)) {
        const d = doc.entities.get(id);
        const points = d?.type === 'dim' ? [d.a, d.b] : d?.type === 'leader' ? d.tips : [];
        if (points.some((w) => hiddenOn(after, before.toPlane(w)))) blind++;
      }
      for (const c of doc.views.cutters(x.id)) if (hiddenOn({ ...after, breaks: c.section ? after.breaks.filter((z) => Math.abs(project(frameOf(x), c.section!.back)[z.axis]) > 0.999) : after.breaks }, project(frameOf(x), c.section?.through ?? c.o))) lost.push(c.section ? `przekroju ${c.section.name}–${c.section.name}` : `szczegółu ${c.detail!.name}`);
    }
    const names = views.slice(1).map((x) => (x.section ? `przekrój ${x.section.name}–${x.section.name}` : LOOKS[x.look].label.toLowerCase()));
    ctx.print([`Schowano ${formatNumber(q - p, 2).replace('.', ',')} ${doc.modelSettings.units}, a wymiary nadal pokazują prawdziwą długość`, ...(names.length ? [`Przerwano też: ${names.join(', ')}`] : []), ...(lost.length ? [`Oznaczenie ${lost.join(', ')} leży w schowanym fragmencie i go nie widać`] : []), ...(blind ? [`Wymiary i opisy, które wskazują schowane miejsce: ${blind}`] : [])].join('. '));
    return;
  }
}

/** Robi miejsce między rzutami, a gdy go brakuje, dobiera mniejszą skalę. */
function* spreadViews(ctx: CommandContext): Script {
  const { doc, tx } = ctx;
  if (!doc.layout || !viewsOf(doc, doc.active).length) { doc.notice('Otwórz arkusz z rzutami brył'); return; }
  const result = arrange(doc, tx, doc.layout);
  if (result === 'fine') { doc.notice('Rzuty na nic nie zachodzą i mieszczą się na arkuszu'); return; }
  if (result === 'moved') { doc.notice(SPREAD); return; }
  const scale = shrink(doc, tx, doc.layout);
  doc.notice(scale ? `Rzuty zmieściły się w skali ${scaleLabel(scale)}` : 'Rzuty nie mieszczą się na tym arkuszu w żadnej skali. Usuń któryś albo przenieś go na inny arkusz');
}

export const VIEWS: readonly CommandDef[] = [
  { name: 'VIEWBASE', label: 'Rzuty brył', aliases: ['RZUTY', 'VB'], run: viewBase, keepOnCancel: true },
  { name: 'SECTIONVIEW', label: 'Przekrój', aliases: ['PRZEKROJ', 'PRZEKRÓJ', 'SEC'], run: sectionView },
  { name: 'DETAILVIEW', label: 'Szczegół w powiększeniu', aliases: ['SZCZEGOL', 'SZCZEGÓŁ', 'DET'], run: detailView },
  { name: 'HALFVIEW', label: 'Półprzekrój', aliases: ['POLPRZEKROJ', 'PÓŁPRZEKRÓJ'], run: halfView },
  { name: 'CUTOUT', label: 'Przekrój cząstkowy', aliases: ['WYRWANIE', 'PRZEKROJCZASTKOWY', 'PRZEKRÓJCZĄSTKOWY'], run: cutoutView },
  { name: 'BREAKVIEW', label: 'Przerwij rzut', aliases: ['PRZERWIJ'], run: breakView },
  { name: 'ARRANGEVIEWS', label: 'Rozsuń rzuty', aliases: ['ROZSUN', 'ROZSUŃ'], run: spreadViews },
];
