import { imageDraft } from '../document/pictures';
import type { Entity, ImageEnt, Picture } from '../document/types';
import { transform } from '../document/entity';
import { scaling } from '../geometry/mat';
import { dist } from '../geometry/vec';
import { type CommandContext, type CommandDef, type Script, askEntity, askNumber, needPoint } from '../interaction/command';

/** Obrazy wybrane w oknie pliku, upuszczone albo wklejone, które czekają na wskazanie miejsca. */
let held: readonly Picture[] = [];
export const holdPictures = (list: readonly Picture[]): void => { held = list; };

/** Okrągła liczba nie większa od n: 1, 2 albo 5 razy potęga dziesięciu. */
function round125(n: number): number {
  const p = 10 ** Math.floor(Math.log10(n));
  return (n / p >= 5 ? 5 : n / p >= 2 ? 2 : 1) * p;
}

function* placeImages(ctx: CommandContext): Script {
  if (!held.length) { ctx.ui('image'); return; }
  const list = held;
  held = [];
  for (const picture of list) {
    const box = ctx.view.box();
    const ratio = picture.w / picture.h;
    // Podkład ma wypełnić pół widoku, a logotyp na arkuszu ma być mały.
    const part = ctx.doc.layout ? 0.15 : 0.5;
    const def = round125(Math.min(box.maxX - box.minX, (box.maxY - box.minY) * ratio) * part);
    const name = list.length > 1 ? `Lewy dolny róg obrazu „${picture.name}”` : 'Lewy dolny róg obrazu';
    const p = yield* needPoint(name, { preview: (q) => [imageDraft(picture, q, def)] });
    const width = yield* askNumber('Szerokość obrazu', { base: p, def, positive: true, preview: (n) => (n > 0 ? [imageDraft(picture, p, n)] : []) });
    if (typeof width === 'number' && width > 0) ctx.tx.add(imageDraft(picture, p, width));
  }
}

const isImage = (e: Entity): e is ImageEnt => e.type === 'image';

/** Dopasowuje podkład do rysunku: znany wymiar na obrazie dostaje swoją prawdziwą długość. */
function* calibrate(ctx: CommandContext): Script {
  const { doc } = ctx;
  const chosen = ctx.selection.entities.filter(isImage);
  const all = [...doc.entities.values()].filter((e) => isImage(e) && doc.isEditable(e)) as ImageEnt[];
  if (!all.length) { ctx.print('Nie ma tu obrazów, które można skalować'); return; }
  let e = chosen.length === 1 ? chosen[0]! : all.length === 1 ? all[0]! : null;
  if (!e) {
    const hit = yield* askEntity('Wskaż krawędź obrazu', { accept: isImage });
    if (!hit || typeof hit === 'string') return;
    e = hit.e as ImageEnt;
  }
  if (!doc.isEditable(e)) { ctx.print('Warstwa obrazu jest zablokowana'); return; }
  const a = yield* needPoint('Pierwszy koniec znanego wymiaru na obrazie');
  const b = yield* needPoint('Drugi koniec', { base: a, preview: (q) => [{ type: 'line', a, b: q }] });
  const now = dist(a, b);
  if (!now) return;
  const real = yield* askNumber('Prawdziwa długość', { positive: true, def: now });
  if (typeof real !== 'number' || real <= 0) return;
  ctx.tx.replace(transform(e, scaling(real / now, undefined, a)));
}

export const IMAGES: readonly CommandDef[] = [
  { name: 'IMAGE', label: 'Wstaw obraz', aliases: ['OBRAZ', 'IAT', 'IMAGEATTACH'], run: placeImages, keepOnCancel: true },
  { name: 'IMAGESCALE', label: 'Skaluj obraz według wymiaru', aliases: ['KALIBRUJ'], run: calibrate },
];
