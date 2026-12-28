import type { BBox } from '../geometry/bbox';
import { type Vec, v } from '../geometry/vec';
import type { Drawing, EntityChange, Transaction } from './document';
import { TITLE_H } from './layout';
import { LINE_SPACING, type TextGeom, textWidth, wrapText } from './strokeFont';
import { screwText } from './screws';
import { type Entity, type LeaderEnt, type Layout, MODEL, type PartsCol, type PartsEnt, type ScrewMark, type Settings, type SolidEnt, paperUnit } from './types';

/** Kolumny wykazu; szerokości w milimetrach dają razem 180, tyle co tabelka rysunkowa. */
export const PARTS_COLS: readonly PartsCol[] = [
  { title: 'Poz.', w: 12, ha: 'center' }, { title: 'Nazwa części', w: 62 }, { title: 'Szt.', w: 12, ha: 'center' },
  { title: 'Materiał', w: 34 }, { title: 'Nr rys. / norma', w: 36 }, { title: 'Uwagi', w: 24 },
];
const [NAME, QTY, NORM] = [1, 2, 4];
const [TEXT, ROW, HEAD, PAD] = [2.5, 6, 7, 1.5];

// ── Wygląd ──────────────────────────────────────────────────────────────────

export interface PartsLine { a: Vec; b: Vec; weight: number }
/** Wykaz rozłożony na to, co widać; korzysta z tego ekran, wydruk, DXF i zaznaczanie. */
export interface PartsShape { lines: PartsLine[]; texts: (TextGeom & { type: 'text' })[]; box: BBox }

export function partsShape(e: Pick<PartsEnt, 'p' | 'cols' | 'rows' | 'up' | 'size'>, s: Settings): PartsShape {
  const k = paperUnit(s) * (e.size ?? 1);
  const lines: PartsLine[] = [];
  const texts: PartsShape['texts'] = [];
  const xs = e.cols.reduce<number[]>((all, c) => [...all, all[all.length - 1]! + c.w * k], [e.p.x]);
  const right = xs[xs.length - 1]!;
  const cells = e.rows.map((r) => e.cols.map((c, i) => wrapText(r[i] ?? '', (c.w - 2 * PAD) * k, TEXT * k, 1).split('\n')));
  const heights = [HEAD, ...cells.map((r) => Math.max(ROW, Math.max(...r.map((c) => c.length - 1)) * LINE_SPACING * TEXT + ROW))].map((n) => n * k);
  const dir = e.up ? 1 : -1;
  let y = e.p.y;
  [e.cols.map((c) => [c.title]), ...cells].forEach((row, i) => {
    const next = y + dir * heights[i]!;
    const [lo, hi] = [Math.min(y, next), Math.max(y, next)];
    row.forEach((rows, j) => {
      const text = rows.join('\n').trim();
      if (!text) return;
      const max = (e.cols[j]!.w - 2 * PAD) * k;
      // Słowo szersze od kolumny maleje, zamiast wychodzić na sąsiednią.
      const h = Math.min(TEXT * k, max / Math.max(...rows.map(textWidth), 0.01));
      const center = i === 0 || e.cols[j]!.ha === 'center';
      const top = (lo + hi) / 2 + ((rows.length - 1) * LINE_SPACING * h + h) / 2;
      texts.push({ type: 'text', p: v(center ? (xs[j]! + xs[j + 1]!) / 2 : xs[j]! + PAD * k, top - h), text: rows.join('\n'), h, rot: 0, ha: center ? 'center' : 'left', va: 'base' });
    });
    y = next;
    lines.push({ a: v(e.p.x, y), b: v(right, y), weight: i === 0 || i === cells.length ? 0.5 : 0.25 });
  });
  lines.push({ a: v(e.p.x, e.p.y), b: v(right, e.p.y), weight: 0.5 });
  xs.forEach((x, i) => lines.push({ a: v(x, e.p.y), b: v(x, y), weight: i === 0 || i === xs.length - 1 ? 0.5 : 0.25 }));
  return { lines, texts, box: { minX: e.p.x, minY: Math.min(e.p.y, y), maxX: right, maxY: Math.max(e.p.y, y) } };
}

/** Miejsce tuż nad tabelką rysunkową, a na arkuszu bez ramki w prawym dolnym rogu. */
export function dockPoint(l: Pick<Layout, 'width' | 'frame'>, cols: readonly PartsCol[] = PARTS_COLS): Vec {
  const w = cols.reduce((n, c) => n + c.w, 0);
  return l.frame ? v(l.width - 10 - w, 10 + TITLE_H) : v(l.width - 5 - w, 5);
}

// ── Numery z kółek ──────────────────────────────────────────────────────────

const isBalloon = (e: Entity | undefined): e is LeaderEnt => e?.type === 'leader' && e.look === 'circle';
const showsModel = (doc: Drawing, space: number): boolean => space !== MODEL && [...doc.entitiesOf(space).values()].some((e) => e.type === 'viewport');
/** Wykaz na arkuszu z rzutem modelu opisuje też kółka narysowane w modelu. */
const sourcesOf = (doc: Drawing, space: number): number[] => (showsModel(doc, space) ? [space, MODEL] : [space]);

export const partsOf = (doc: Drawing, space: number): PartsEnt[] => [...doc.entitiesOf(space).values()].filter((e): e is PartsEnt => e.type === 'parts');

export function numbersIn(doc: Drawing, space: number): Set<string> {
  return new Set(sourcesOf(doc, space).flatMap((s) => [...doc.entitiesOf(s).values()].filter(isBalloon).map((e) => e.text.trim())).filter(Boolean));
}

/** Najpierw liczby rosnąco, potem oznaczenia takie jak 3a czy S1. */
const byNumber = (a: readonly string[], b: readonly string[]): number => {
  const [x, y] = [a[0]!, b[0]!];
  return Number(/^\D/.test(x)) - Number(/^\D/.test(y)) || x.localeCompare(y, 'pl', { numeric: true });
};
const sorted = (rows: readonly (readonly string[])[]): (readonly string[])[] => [...rows].sort(byNumber);
export const blankRow = (cols: readonly PartsCol[], pos: string): string[] => cols.map((_, i) => (i === 0 ? pos : i === QTY ? '1' : ''));
const isBlank = (row: readonly string[]): boolean => row.every((c, i) => i === 0 || !c.trim() || (i === QTY && c.trim() === '1'));

/** Dopisuje pozycje, które są na rysunku, a nie ma ich w wykazie. */
export function withMissing(e: PartsEnt, numbers: Iterable<string>): PartsEnt {
  const have = new Set(e.rows.map((r) => r[0]!.trim()));
  const more = [...numbers].filter((n) => !have.has(n));
  return more.length ? { ...e, rows: sorted([...e.rows, ...more.map((n) => blankRow(e.cols, n))]) } : e;
}

// ── Śruby ───────────────────────────────────────────────────────────────────

const keyOf = (s: ScrewMark): string => `${s.norm} ${screwText(s)}`;
const cellsOf = (key: string): { name: string; norm: string } => { const i = key.lastIndexOf(' '); return { name: `Śruba ${key.slice(i + 1)}`, norm: key.slice(0, i) }; };
/** Śruby, które widać w tej przestrzeni: w modelu wszystkie, a na arkuszu te z jego rzutów. */
function screwsIn(doc: Drawing, space: number): Map<string, number> {
  const all = [...doc.entitiesOf(MODEL).values()].filter((e): e is SolidEnt => e.type === 'solid' && !!e.shape.screw && doc.isVisible(e));
  const views = [...doc.entitiesOf(space).values()].filter((e) => e.type === 'view');
  const whole = space === MODEL || showsModel(doc, space) || views.some((v) => !v.sources);
  const ids = new Set(views.flatMap((v) => v.sources ?? []));
  const out = new Map<string, number>();
  for (const e of all) if (whole || ids.has(e.id)) out.set(keyOf(e.shape.screw!), (out.get(keyOf(e.shape.screw!)) ?? 0) + 1);
  return out;
}
/** Wiersze śrub według tego, co widać. Śruba zmieniona na inną zostaje w swoim wierszu razem z tym, co do niego wpisano. */
function withScrews(e: PartsEnt, found: ReadonlyMap<string, number>, taken: ReadonlySet<string>, notes: string[]): PartsEnt {
  let rows = [...e.rows];
  let list = [...(e.screws ?? [])];
  if (!list.length && !found.size) return e;
  const at = (pos: string) => rows.findIndex((r) => r[0]!.trim() === pos);
  const cell = (row: readonly string[], i: number, text: string) => row.map((c, k) => (k === i ? text : c));
  const fresh = [...found.keys()].filter((k) => !list.some((x) => x.mark === k));
  list = list.flatMap((x) => {
    if (found.has(x.mark)) return [x];
    if (x.pos === null) return [];
    const i = at(x.pos);
    if (i < 0) return [];
    const next = fresh.shift();
    const old = cellsOf(x.mark);
    if (next) {
      const now = cellsOf(next);
      // Nazwa i norma zmieniają się tylko tam, gdzie nikt ich nie poprawił.
      if (rows[i]![NAME] === old.name) rows[i] = cell(rows[i]!, NAME, now.name);
      if (rows[i]![NORM] === old.norm) rows[i] = cell(rows[i]!, NORM, now.norm);
      return [{ pos: x.pos, mark: next }];
    }
    if (rows[i]!.every((c, k) => k === 0 || k === QTY || !c.trim() || (k === NAME && c === old.name) || (k === NORM && c === old.norm))) rows = rows.filter((_, k) => k !== i);
    else notes.push(`Pozycja ${x.pos} została w wykazie, chociaż jej śrub już nie ma, bo ma wpisane dane. Usuń ją w oknie wykazu, jeśli jest zbędna`);
    return [];
  });
  for (const mark of fresh) {
    const used = [...rows.map((r) => Number(r[0])), ...[...taken].map(Number)].filter(Number.isInteger);
    const pos = String(Math.max(0, ...used) + 1);
    const { name, norm } = cellsOf(mark);
    rows.push(cell(cell(blankRow(e.cols, pos), NAME, name), NORM, norm));
    list.push({ pos, mark });
  }
  for (const x of list) { const i = x.pos === null ? -1 : at(x.pos); if (i >= 0) rows[i] = cell(rows[i]!, QTY, String(found.get(x.mark) ?? 0)); }
  const { screws: _, ...rest } = e;
  return { ...rest, rows, ...(list.length && { screws: list }) };
}

/**
 * Wołane przed zatwierdzeniem transakcji: wykazy idą za zmianami kółek w tym samym kroku cofania.
 * Wpisanych danych nigdy nie kasuje; zwraca komunikaty o pozycjach, które zostały bez kółka.
 */
export function refreshParts(doc: Drawing, tx: Transaction, changes: readonly EntityChange[]): string[] {
  const turned = changes.filter((c) => isBalloon(c.before) || isBalloon(c.after));
  const bolted = changes.some((c) => [c.before, c.after].some((x) => x?.type === 'parts' || x?.type === 'view' || (x?.type === 'solid' && !!x.shape.screw)));
  if (!turned.length && !bolted) return [];
  const notes: string[] = [];
  for (const space of doc.spaces) for (const e of partsOf(doc, space)) {
    const from = sourcesOf(doc, space);
    const mine = turned.filter((c) => from.includes(c.space));
    if (!mine.length && !bolted) continue;
    const now = numbersIn(doc, space);
    let rows = [...e.rows];
    let { screws } = e;
    // Wykaz zmieniony w oknie ma już właściwe numery; wystarczy dopisać brakujące.
    if (!changes.some((c) => c.key === e.id)) {
      const find = (n: string) => rows.findIndex((r) => r[0]!.trim() === n);
      for (const c of mine) {
        if (!isBalloon(c.before)) continue;
        const old = c.before.text.trim();
        const i = find(old);
        if (now.has(old) || i < 0) continue;
        const next = isBalloon(c.after) ? c.after.text.trim() : '';
        if (next && find(next) < 0) { rows[i] = [next, ...rows[i]!.slice(1)]; screws = screws?.map((x) => (x.pos === old ? { ...x, pos: next } : x)); }
        else if (isBlank(rows[i]!)) rows = rows.filter((_, k) => k !== i);
        else notes.push(`Pozycja ${old} została w wykazie, bo ma wpisane dane. Usuń ją w oknie wykazu, jeśli jest zbędna`);
      }
    }
    const next = withScrews(withMissing({ ...e, rows, ...(screws && { screws }) }, now), screwsIn(doc, space), now, notes);
    if (JSON.stringify([next.rows, next.screws]) !== JSON.stringify([e.rows, e.screws])) tx.replace({ ...next, rows: sorted(next.rows) });
  }
  return notes;
}

/** Wiersz po edycji w oknie; from to jego numer sprzed zmiany, null = nowy. */
export interface PartsRow { from: string | null; cells: readonly string[] }

/** Zapisuje treść z okna. Zmieniony numer pozycji zmienia też kółka na rysunku. */
export function applyParts(doc: Drawing, tx: Transaction, e: PartsEnt, rows: readonly PartsRow[], cols: readonly PartsCol[]): void {
  const renamed = new Map(rows.flatMap((r) => (r.from !== null && r.from !== r.cells[0]!.trim() ? [[r.from, r.cells[0]!.trim()] as const] : [])));
  const space = doc.spaceOf(e.id) ?? doc.active;
  if (renamed.size) for (const s of sourcesOf(doc, space)) for (const b of [...doc.entitiesOf(s).values()]) {
    const next = isBalloon(b) ? renamed.get(b.text.trim()) : undefined;
    if (next) tx.replace({ ...b, text: next } as LeaderEnt);
  }
  // Wiersz śrub idzie za swoim numerem, a usunięty nie wraca, dopóki te same śruby są na rysunku.
  const screws = e.screws?.map((x) => ({ ...x, pos: rows.find((r) => r.from !== null && r.from === x.pos)?.cells[0]!.trim() ?? null }));
  tx.replace({ ...e, cols, rows: sorted(rows.map((r) => r.cells.map((c) => c.trim()))), ...(screws && { screws }) });
}

/** Średnik i znak BOM, bo tak pliki otwiera polski Excel. */
export function partsCsv(e: Pick<PartsEnt, 'cols' | 'rows'>): string {
  const cell = (raw: string): string => {
    const s = raw.replace(/\s*\n\s*/g, ' ');
    // Tekst, który arkusz kalkulacyjny wykonałby jako formułę, zostaje zwykłym tekstem.
    const safe = /^[=+@\t]|^-(?=\D)/.test(s) ? `'${s}` : s;
    return /[;"]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return `\uFEFF${[e.cols.map((c) => c.title), ...e.rows].map((r) => r.map(cell).join(';')).join('\r\n')}\r\n`;
}
