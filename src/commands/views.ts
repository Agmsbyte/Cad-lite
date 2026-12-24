import { type LookName, LOOKS } from '../document/looks';
import { paperArea, scaleLabel } from '../document/layout';
import { type Draft, UNIT_MM } from '../document/types';
import { boxMiddle, viewDraft, viewSet, viewSize, viewsOf } from '../document/viewSet';
import { type Vec, v } from '../geometry/vec';
import { type CommandContext, type CommandDef, type Script, askNumber, askPoint } from '../interaction/command';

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
  const base = old.find((e) => e.look !== 'iso');
  // Wspólny punkt odniesienia trzyma nowe rzuty w linii ze starymi, nawet gdy bryła od tamtej pory urosła.
  const o = base?.o ?? boxMiddle(box);
  let scale = base?.scale ?? viewSet(doc, area, null)[0]!.scale;
  let look: LookName = base ? 'top' : 'front';
  const near = (p: Vec): Vec => {
    if (look === 'iso') return p;
    const pull = (k: 'x' | 'y') => viewsOf(doc, doc.active).filter((e) => e.look !== 'iso').map((e) => e.p[k]).find((c) => Math.abs(c - p[k]) < ALIGN) ?? p[k];
    return v(pull('x'), pull('y'));
  };
  const frame = (q: Vec): Draft[] => {
    const p = near(q);
    const k = UNIT_MM[doc.modelSettings.units] / scale;
    const s = viewSize(look, box);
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

export const VIEWS: readonly CommandDef[] = [
  { name: 'VIEWBASE', label: 'Rzuty brył', aliases: ['RZUTY', 'VB'], run: viewBase, keepOnCancel: true },
];
