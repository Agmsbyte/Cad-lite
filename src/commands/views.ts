import { SPREAD, arrange, shrink } from '../document/arrange';
import { centred, detailScale } from '../document/detail';
import { type LookName, LOOKS } from '../document/looks';
import { paperArea, scaleLabel } from '../document/layout';
import { sectionMark } from '../document/projection';
import { type Draft, type Entity, UNIT_MM, type ViewEnt } from '../document/types';
import { boxMiddle, sectionDraft, sectionName, sideOf, viewDraft, viewSet, viewSize, viewUnder, viewsOf } from '../document/viewSet';
import { type Vec, add, dist, mul, norm, sub, v } from '../geometry/vec';
import { type CommandContext, type CommandDef, type Script, askEntity, askNumber, askPoint, needPoint } from '../interaction/command';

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
  const base = old.find((e) => e.look !== 'iso' && !e.detail);
  // Wspólny punkt odniesienia trzyma nowe rzuty w linii ze starymi, nawet gdy bryła od tamtej pory urosła.
  const o = base?.o ?? boxMiddle(box);
  let scale = base?.scale ?? viewSet(doc, area, null)[0]!.scale;
  let look: LookName = base ? 'top' : 'front';
  const near = (p: Vec): Vec => {
    if (look === 'iso') return p;
    const pull = (k: 'x' | 'y') => viewsOf(doc, doc.active).filter((e) => e.look !== 'iso' && !e.detail).map((e) => e.p[k]).find((c) => Math.abs(c - p[k]) < ALIGN) ?? p[k];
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
    ctx.tx.add(viewDraft(look, near(p), o, scale, null));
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
    return [{ type: 'polyline', closed: true, pts: [v(d.p.x - w, d.p.y - h), v(d.p.x + w, d.p.y - h), v(d.p.x + w, d.p.y + h), v(d.p.x - w, d.p.y + h)] }, ...(sectionMark(on, d, mm, body)?.drafts ?? [])];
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
    type: 'view', look: on.look, p, o: on.o, scale, sources: on.sources, hidden: on.hidden, axes: on.axes, ...(on.section && { section: on.section }),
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
  { name: 'ARRANGEVIEWS', label: 'Rozsuń rzuty', aliases: ['ROZSUN', 'ROZSUŃ'], run: spreadViews },
];
