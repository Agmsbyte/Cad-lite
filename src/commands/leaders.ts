import { isDatum } from '../document/gtol';
import { nextNumber } from '../document/leader';
import { finishText, isMark, settle } from '../document/finish';
import { anchorAt, edgeAt, linkedLeader } from '../document/leaderLinks';
import type { Draft, Finish, LeaderEnt } from '../document/types';
import { type Vec, dist } from '../geometry/vec';
import { type CommandContext, type CommandDef, type Script, askEntity, askPoint, askText, needPoint } from '../interaction/command';

export type Note = Omit<LeaderEnt, 'id' | 'layer' | 'color' | 'linetype' | 'weight'>;

const THIN = 0.25;

/** Dodaje odnośnik powiązany z tym, na co wskazuje. */
export function place(ctx: CommandContext, note: Note): void {
  // Norma każe rysować odnośniki cienką linią; na grubej grot ginie.
  const thick = ctx.doc.layerOf({ layer: ctx.doc.settings.currentLayer }).weight > THIN;
  const e = ctx.tx.add({ ...note, ...(thick && { weight: THIN }) } as Draft) as LeaderEnt;
  const next = linkedLeader(ctx.doc, e);
  if (next !== e) ctx.tx.replace(next);
}

/** Zgodnie z normą linia kończy się strzałką na krawędzi, a kropką wewnątrz pola. */
export const endAt = (ctx: CommandContext, p: Vec): Pick<Note, 'end'> => (anchorAt(ctx.doc, p)?.inside ? { end: 'dot' } : {});

function* describe(ctx: CommandContext): Script {
  const first = yield* askPoint('Miejsce, którego dotyczy opis', { edge: true });
  if (!first || typeof first === 'string') return;
  const tips = [first];
  const end = endAt(ctx, first);
  const make = (at: Vec, text = 'Opis'): Note => ({ type: 'leader', tips: [...tips], at, text, ...end });
  let at: Vec;
  for (;;) {
    const p = yield* askPoint('Położenie opisu', { base: tips[tips.length - 1]!, preview: (q) => [make(q)], keywords: [{ key: 'K', label: 'Kolejna strzałka' }] });
    if (p === null) return;
    if (typeof p === 'string') { tips.push(yield* needPoint('Kolejne miejsce', { edge: true })); continue; }
    if (dist(p, first) > 0) { at = p; break; }
  }
  const text = (yield* askText('Treść (\\P zaczyna nowy wiersz)'))?.replace(/\\P/g, '\n').trim();
  if (text) place(ctx, make(at, text)); else ctx.print('Odnośnik bez opisu nie powstał');
}

/** Numery części w kółkach, jeden po drugim. */
function* number(ctx: CommandContext): Script {
  for (;;) {
    const tip = yield* askPoint('Część do ponumerowania', { edge: true });
    if (!tip || typeof tip === 'string') return;
    const next = String(nextNumber(ctx.doc.entities.values()));
    const make = (at: Vec, text = next): Note => ({ type: 'leader', tips: [tip], at, text, look: 'circle', ...endAt(ctx, tip) });
    const at = yield* needPoint('Położenie numeru', { base: tip, preview: (q) => [make(q)] });
    if (dist(at, tip) === 0) continue;
    const text = (yield* askText('Numer', next))?.trim();
    if (text) place(ctx, make(at, text));
  }
}

function* addTips(ctx: CommandContext): Script {
  const usable = (e: { type: string }): e is LeaderEnt => e.type === 'leader' && !isMark(e) && !isDatum(e);
  const chosen = ctx.selection.entities.filter(usable);
  let e = chosen.length === 1 ? chosen[0]! : null;
  if (!e) {
    const hit = yield* askEntity('Wskaż odnośnik', { accept: (x) => usable(x) && ctx.doc.isEditable(x) });
    if (!hit || typeof hit === 'string') return;
    e = hit.e as LeaderEnt;
  }
  if (!ctx.doc.isEditable(e)) { ctx.print('Warstwa odnośnika jest zablokowana'); return; }
  for (;;) {
    const p = yield* askPoint('Kolejne miejsce', { base: e.at, edge: true, preview: (q) => [{ type: 'line', a: e!.at, b: q }] });
    if (!p || typeof p === 'string') return;
    if (dist(p, e.at) === 0) continue;
    e = linkedLeader(ctx.doc, { ...e, tips: [...e.tips, p] });
    ctx.tx.replace(e);
  }
}

const KINDS = { D: ['any', 'Dowolna obróbka'], U: ['cut', 'Usuwanie materiału'], B: ['keep', 'Bez usuwania'] } as const;

/** Znaki chropowatości, jeden po drugim; rodzaj i wartość podpowiada ostatni znak na rysunku. */
function* surface(ctx: CommandContext): Script {
  const { doc } = ctx;
  const { settings } = doc;
  const last = [...doc.entities.values()].filter(isMark).reduce<LeaderEnt | null>((a, b) => (a && a.id > b.id ? a : b), null);
  let kind: Finish['kind'] = last?.finish?.kind ?? 'cut';
  let text = last?.text || finishText('3.2', settings);
  const ask = function* () { const s = yield* askText('Wartość, np. 3,2 albo Rz 25', text); return s === null ? null : (text = finishText(s, settings)); };
  for (;;) {
    const tip = yield* askPoint('Krawędź powierzchni', { edge: true, keywords: [{ key: 'R', label: 'Rodzaj' }, { key: 'Z', label: 'Zbiorczy' }] });
    if (!tip) return;
    if (tip === 'R') {
      const a = yield { kind: 'text', prompt: 'Rodzaj', keywords: Object.entries(KINDS).map(([key, [, label]]) => ({ key, label })) };
      const key = a.t === 'key' ? a.key : a.t === 'text' ? a.s.trim().toUpperCase() : '';
      if (Object.hasOwn(KINDS, key)) kind = KINDS[key as keyof typeof KINDS][0];
      continue;
    }
    if (tip === 'Z') {
      const make = (p: Vec): Note => ({ type: 'leader', tips: [p], at: p, text, look: 'finish', finish: { kind, n: Math.PI / 2, all: true } });
      const sheet = doc.layout;
      const p = sheet ? null : yield* needPoint('Położenie znaku', { preview: (q) => [make(q)] });
      if ((yield* ask()) === null) return;
      if (p) { place(ctx, make(p)); return; }
      // Na arkuszu jest jeden taki znak i ma stałe miejsce.
      for (const e of [...doc.entities.values()]) if (isMark(e) && e.finish.dock) ctx.tx.erase(e.id);
      const note = make({ x: 0, y: 0 });
      place(ctx, { ...note, finish: { ...note.finish!, dock: true } });
      return;
    }
    if (typeof tip === 'string') return;
    const host = anchorAt(doc, tip);
    const edge = host && !host.inside ? edgeAt(doc, host.id, tip) : null;
    const make = (at: Vec): Note => settle<Note>({ type: 'leader', tips: [tip], at: tip, text, look: 'finish', finish: { kind } }, at, edge, settings);
    const at = yield* needPoint('Strona krawędzi albo dalsze miejsce ze strzałką', { base: tip, preview: (q) => [make(q)] });
    if ((yield* ask()) === null) return;
    place(ctx, make(at));
  }
}

export const LEADERS: readonly CommandDef[] = [
  { name: 'LEADER', label: 'Odnośnik z opisem', aliases: ['LE', 'ODNOSNIK', 'ODNOŚNIK', 'MLEADER', 'MLD'], run: describe },
  { name: 'BALLOON', label: 'Numer pozycji w kółku', aliases: ['POZYCJA', 'BAL'], run: number, keepOnCancel: true },
  { name: 'SURFACE', label: 'Znak chropowatości', aliases: ['CHROPOWATOSC', 'CHROPOWATOŚĆ', 'CHROP'], run: surface, keepOnCancel: true },
  { name: 'LEADERADD', label: 'Dodaj strzałkę do odnośnika', aliases: ['DODAJSTRZALKE', 'DODAJSTRZAŁKĘ'], run: addTips, keepOnCancel: true },
];
