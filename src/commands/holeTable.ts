import { fitsTable, fitted, fromZero, holeTable, holesOn, tablePlace, tableShape, viewOf, zeroMark } from '../document/holeTable';
import type { Draft, Entity, ViewEnt } from '../document/types';
import { viewsOf } from '../document/viewSet';
import { type Vec, v } from '../geometry/vec';
import { type Answer, type Ask, type CommandContext, type CommandDef, type Script, askEntity, askPoint } from '../interaction/command';

/** Punkt zerowy na płaszczyźnie rzutu; null = lewy dolny róg, undefined = przerwano. */
function* askZero(ctx: CommandContext, view: ViewEnt): Generator<Ask, Vec | null, Answer> {
  for (;;) {
    const p = yield* askPoint('Punkt zerowy na rzucie', { def: 'lewy dolny róg', preview: (q) => zeroMark(q).drafts });
    if (p === null) return null;
    if (typeof p !== 'string') return ctx.doc.views.map(view).toPlane(p);
  }
}

/** Tabela jest jedna na rzut: komenda ją wstawia, a dla zaznaczonej tabeli zmienia punkt zerowy. */
function* table(ctx: CommandContext): Script {
  const { doc } = ctx;
  const [one] = ctx.selection.entities.length === 1 ? ctx.selection.entities : [];
  if (one?.type === 'holes') {
    const view = viewOf(doc, one);
    if (!view || !doc.isEditable(one)) { ctx.print('Tej tabeli nie można teraz zmienić: jej warstwa jest zablokowana'); return; }
    const zero = yield* askZero(ctx, view);
    ctx.tx.replace(fromZero(doc, one, zero));
    return;
  }
  const { layout } = doc;
  const views = layout ? viewsOf(doc, doc.active).filter((e) => fitsTable(e) && doc.isVisible(e)) : [];
  if (!layout || !views.length) { ctx.print('Tabelę otworów wstawia się na arkusz z rzutem z przodu, z góry albo z boku'); return; }
  const withHoles = views.filter((e) => holesOn(doc, e).length);
  if (!withHoles.length) { ctx.print('Na rzutach nie widać od czoła żadnego otworu. Otwory z pliku STEP znajdzie komenda ROZPOZNAJOTWORY'); return; }
  let view: ViewEnt | null = fitsTable(one) ? one : withHoles.length === 1 ? withHoles[0]! : null;
  while (!view) {
    const hit = yield* askEntity('Rzut z otworami', { accept: (e: Entity) => fitsTable(e) });
    if (!hit || typeof hit === 'string') return;
    if (fitsTable(hit.e)) view = hit.e;
  }
  const on = view;
  const old = doc.views.table(on.id);
  if (old) { ctx.selection.replace([old.id]); ctx.print('Ten rzut ma już tabelę otworów. Punkt zerowy i numerację zmienisz w panelu'); return; }
  if (!holesOn(doc, on).length) { ctx.print('Na tym rzucie nie widać od czoła żadnego otworu. Wskaż rzut, na którym otwory są okrągłe'); return; }
  const zero = yield* askZero(ctx, on);
  const draft = holeTable(doc, on, v(0, 0), zero);
  if (!draft) return;
  const at = (p: Vec) => fitted({ ...draft, p }, layout, doc.settings);
  const outline = (p: Vec): Draft[] => {
    const b = tableShape(at(p), doc.settings).box;
    return [{ type: 'polyline', closed: true, pts: [v(b.minX, b.minY), v(b.maxX, b.minY), v(b.maxX, b.maxY), v(b.minX, b.maxY)] }];
  };
  const p = yield* askPoint('Lewy górny róg tabeli', { def: 'prawy górny róg arkusza', preview: outline });
  if (typeof p === 'string') return;
  ctx.tx.add(at(p ?? tablePlace(layout, draft, doc.settings)));
  // Zaznaczenie zasłaniałoby treść.
  ctx.selection.clear();
  ctx.print(`Otwory w tabeli: ${draft.rows.length}. Kliknij tabelę, żeby zmienić punkt zerowy albo numerację`);
}

export const HOLE_TABLE: readonly CommandDef[] = [
  { name: 'HOLETABLE', label: 'Tabela otworów', aliases: ['TABELAOTWOROW', 'TABELAOTWORÓW'], run: table },
];
