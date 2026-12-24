import { PARTS_COLS, dockPoint, numbersIn, partsOf, partsShape, withMissing } from '../document/parts';
import type { Draft, PartsEnt } from '../document/types';
import type { Vec } from '../geometry/vec';
import { type CommandContext, type CommandDef, type Script, askPoint } from '../interaction/command';

/** Wykaz jest na arkuszu jeden: komenda go wstawia, a następnym razem otwiera do edycji. */
function* partsList(ctx: CommandContext): Script {
  const { doc } = ctx;
  const old = partsOf(doc, doc.active)[0];
  if (old) { ctx.selection.replace([old.id]); ctx.ui('parts'); return; }
  const numbers = numbersIn(doc, doc.active);
  const make = (p: Vec, up: boolean): PartsEnt => withMissing({ id: 0, layer: '', color: null, linetype: null, weight: null, type: 'parts', p, cols: PARTS_COLS, rows: [], up }, numbers);
  const outline = (p: Vec): Draft[] => {
    const { minX, minY, maxX, maxY } = partsShape(make(p, false), doc.settings).box;
    return [{ type: 'polyline', closed: true, pts: [{ x: minX, y: minY }, { x: maxX, y: minY }, { x: maxX, y: maxY }, { x: minX, y: maxY }] }];
  };
  const p = yield* askPoint('Lewy górny róg wykazu', { preview: outline, ...(doc.layout && { def: doc.layout.frame ? 'nad tabelką' : 'w rogu arkusza' }) });
  const dock = p === null && doc.layout ? dockPoint(doc.layout) : null;
  const at = dock ?? p;
  if (!at || typeof at === 'string') return;
  const { id: _, layer: _l, ...draft } = make(at, !!dock);
  const e = ctx.tx.add({ ...draft, ...(dock && { dock: true as const }) } as Draft);
  ctx.selection.replace([e.id]);
  if (!numbers.size) ctx.print('Na rysunku nie ma jeszcze numerów pozycji. Dodasz je komendą POZYCJA, a wykaz sam je dopisze');
  ctx.ui('parts');
}

export const PARTS: readonly CommandDef[] = [
  { name: 'PARTSLIST', label: 'Wykaz części', aliases: ['WYKAZ', 'BOM'], run: partsList },
];
