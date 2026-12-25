import { sectionMark } from '../document/projection';
import { bentPath, mainOf, steppedPath } from '../document/steps';
import { type Draft, UNIT_MM, type ViewEnt } from '../document/types';
import { brokenDraft, sectionDraft, sectionName, sideOf, viewSize, viewsOf } from '../document/viewSet';
import { type Vec, dist, mul, v } from '../geometry/vec';
import { type CommandContext, type CommandDef, type Script, askPoint } from '../interaction/command';

type Mode = 'steps' | 'bent';
/** Poziomo czy pionowo stoją płaszczyzny; auto dobiera kierunek, w którym punkty są bardziej rozrzucone. */
type Way = 'auto' | 'H' | 'V';

function pathOf(points: readonly Vec[], mode: Mode, way: Way): Vec[] | null {
  if (mode === 'bent') { const l = bentPath(points); return l.length > 1 ? l : null; }
  const span = (k: 'x' | 'y') => Math.max(...points.map((p) => p[k])) - Math.min(...points.map((p) => p[k]));
  const flat = way === 'auto' ? span('x') >= span('y') : way === 'H';
  // Gdy w lepszym kierunku dwa punkty stoją naprzeciw siebie, sam program próbuje jeszcze drugiego.
  return steppedPath(points, flat) ?? (way === 'auto' ? steppedPath(points, !flat) : null);
}

/** Przekrój łamany: punkty, przez które przechodzi cięcie, i miejsce na arkuszu. */
function* brokenView(ctx: CommandContext): Script {
  const { doc } = ctx;
  const plain = viewsOf(doc, doc.active).filter((e) => e.look !== 'iso' && !e.section && !e.detail && doc.isVisible(e));
  if (!doc.layout || !plain.length) { ctx.print('Przekrój prowadzi się przez rzut brył na arkuszu. Wstaw go komendą RZUTY'); return; }
  const chosen = plain.filter((e) => ctx.selection.entities.some((x) => x.id === e.id));
  ctx.selection.clear();
  /** Rzut, na którym leży pierwszy punkt, a gdy linia zaczyna się poza bryłą, najbliższy. */
  const nearest = (p: Vec) => {
    const away = (e: ViewEnt) => { const b = doc.views.lines(e).body; return Math.hypot(Math.max(b.minX - p.x, 0, p.x - b.maxX), Math.max(b.minY - p.y, 0, p.y - b.maxY)); };
    return [...plain].sort((x, y) => away(x) - away(y))[0]!;
  };
  let mode = 'steps' as Mode;
  let way = 'auto' as Way;
  const points: Vec[] = [];
  const line = (l: readonly Vec[]): Draft[] => { const p = pathOf(l, mode, way); return p ? [{ type: 'polyline', closed: false, pts: p }] : l.map((c) => ({ type: 'circle', c, r: 1 })); };
  for (;;) {
    const n = points.length;
    const p: Vec | string | null = yield* askPoint(`Punkt ${n + 1}, linia ${mode === 'steps' ? 'z uskokami' : 'pod kątem'}`, {
      ...(mode === 'bent' && n && { base: points[n - 1]! }), preview: (q) => line([...points, q]),
      keywords: [mode === 'steps' ? { key: 'K', label: 'Pod kątem' } : { key: 'S', label: 'Z uskokami' }, ...(mode === 'steps' ? [{ key: 'H', label: 'Poziomy' }, { key: 'V', label: 'Pionowy' }] : []), ...(n ? [{ key: 'C', label: 'Cofnij' }] : [])],
    });
    if (p === 'K' || p === 'S') { mode = p === 'K' ? 'bent' : 'steps'; continue; }
    if (p === 'H' || p === 'V') { way = p; continue; }
    if (p === 'C') { points.pop(); continue; }
    if (typeof p === 'string') continue;
    if (p) { if (!points.some((q) => dist(p, q) < 1e-6)) points.push(p); continue; }
    if (n < 2) return;
    if (pathOf(points, mode, way)) break;
    ctx.print('Dwa punkty stoją naprzeciw siebie i linia z uskokami nie przejdzie przez oba. Zmień kierunek albo wybierz przekrój pod kątem');
  }
  const path = pathOf(points, mode, way)!;
  const on = chosen.length === 1 ? chosen[0]! : nearest(points[0]!);
  const { body, visible } = doc.views.lines(on);
  const main = mainOf(path);
  const [a, b] = [path[main]!, path[main + 1]!];
  const name = sectionName(doc);
  let turned = false;
  const make = (p: Vec) => {
    const n = mul(sideOf(a, b, p), turned ? -1 : 1);
    return path.length < 3 ? sectionDraft(doc, on, a, n, p, name) : brokenDraft(doc, on, path, n, p, name);
  };
  if (!make(v(a.x - (b.y - a.y), a.y + (b.x - a.x)))) { ctx.print('Linia przekroju nie przechodzi przez bryłę'); return; }
  const mm = UNIT_MM[doc.modelSettings.units];
  const box = doc.views.box(on.sources)!;
  const preview = (q: Vec): Draft[] => {
    const d = make(q);
    if (!d) return [];
    const s = viewSize(d.section!, box);
    const [w, h] = [(s.w * mm) / d.scale / 2, (s.h * mm) / d.scale / 2];
    return [{ type: 'polyline', closed: true, pts: [v(d.p.x - w, d.p.y - h), v(d.p.x + w, d.p.y - h), v(d.p.x + w, d.p.y + h), v(d.p.x - w, d.p.y + h)] }, ...(sectionMark(on, d, doc.views.map(on), body, visible)?.drafts ?? [])];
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

export const STEPS: readonly CommandDef[] = [
  { name: 'STEPSECTION', label: 'Przekrój łamany', aliases: ['PRZEKROJLAMANY', 'PRZEKRÓJŁAMANY', 'LAMANY'], run: brokenView },
];
