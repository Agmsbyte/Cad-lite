import { deviations, parseFit } from './fits';
import { type DimTol, type Settings, UNIT_MM } from './types';

/** Kawałek opisu wymiaru: zwykły tekst albo dwie liczby jedna nad drugą. */
export type Run = string | { up: string; low: string };

const PAIR = /^[A-Za-z]{1,2}\d{1,2}(?:\/[A-Za-z]{1,2}\d{1,2})?$/;

/** H7, js6 albo para otwór/wałek, np. H7/g6. */
export const isFit = (s: string): boolean => PAIR.test(s) && s.split('/').every((x) => parseFit(x));

/** Liczba bez zbędnych zer, z separatorem z ustawień rysunku. */
export const local = (n: string, s: Settings): string => (s.comma ? n.replace('.', ',') : n);
const digitsOf = (n: number): number => (String(Number(Math.abs(n).toFixed(5))).split('.')[1] ?? '').length;

/** Odchyłka ze znakiem; zero jest zerem, a reszta ma tyle miejsc, ile druga odchyłka. */
function signed(n: number, digits: number, s: Settings): string {
  const t = Math.abs(n).toFixed(digits);
  return Number(t) === 0 ? '0' : `${n > 0 ? '+' : '-'}${local(t, s)}`;
}
const plain = (n: number, s: Settings): string => local(Math.abs(n).toFixed(digitsOf(n)), s);

/** Obie odchyłki z taką samą liczbą miejsc po przecinku, jak każe norma. */
export function pair(up: number, low: number, s: Settings, unit = ''): { up: string; low: string } {
  const digits = Math.max(digitsOf(up), digitsOf(low));
  return { up: signed(up, digits, s) + unit, low: signed(low, digits, s) + unit };
}

/** Wymiary graniczne, też z równą liczbą miejsc. */
export function limits(value: number, up: number, low: number, s: Settings, unit = ''): { up: string; low: string } {
  const digits = Math.max(digitsOf(value + up), digitsOf(value + low));
  return { up: local((value + up).toFixed(digits), s) + unit, low: local((value + low).toFixed(digits), s) + unit };
}

/** Odchyłki pasowania w jednostkach rysunku; null dla pary i dla wymiaru spoza normy. */
export function fitLimits(code: string, value: number, s: Settings): { up: number; low: number } | null {
  const mm = UNIT_MM[s.units];
  const d = deviations(code, value * mm);
  return d && { up: d.up / mm, low: d.low / mm };
}

/** Tolerancja dopisana za zmierzoną wartością. value = 0, gdy wielkości nie dotyczą pasowania ISO. */
export function tolRuns(tol: DimTol, value: number, s: Settings, unit = ''): Run[] {
  if (tol.t === 'sym') return [` ±${plain(tol.v, s)}${unit}`];
  if (tol.t !== 'fit') return [pair(tol.up, tol.low, s, unit)];
  const d = tol.dev && value > 0 ? fitLimits(tol.code, value, s) : null;
  if (!d) return [` ${tol.code}`];
  return Math.abs(d.up + d.low) < 1e-12 ? [` ${tol.code} (±${plain(d.up, s)})`] : [` ${tol.code} (`, pair(d.up, d.low, s), ')'];
}

/** Czyta to, co wpisał użytkownik: undefined = bez tolerancji, null = nie wiadomo, o co chodzi. */
export function parseTol(input: string): DimTol | undefined | null {
  const s = input.trim().replace(/[−–]/g, '-').replace(/,/g, '.');
  if (!s) return undefined;
  if (isFit(s)) return { t: 'fit', code: s };
  const both = /^(?:±|\+\/-|\+-|%%p)?\s*(\d+(?:\.\d+)?)$/i.exec(s);
  if (both) return s.startsWith('+') && !/^\+\/?-/.test(s) ? null : Number(both[1]) > 0 ? { t: 'sym', v: Number(both[1]) } : null;
  const two = /^([+-]?)\s*(\d+(?:\.\d+)?)(?:[\s/;^]+([+-]?)\s*(\d+(?:\.\d+)?))?$/.exec(s);
  if (!two) return null;
  // Znak musi być podany przy każdej odchyłce poza zerem.
  const value = (sign: string | undefined, n: string | undefined): number | null => (n === undefined || Number(n) === 0 ? 0 : sign ? Number(n) * (sign === '-' ? -1 : 1) : null);
  const [a, b] = [value(two[1], two[2]), value(two[3], two[4])];
  if (a === null || b === null || a === b) return null;
  const [up, low] = [Math.max(a, b), Math.min(a, b)];
  return up === -low ? { t: 'sym', v: up } : { t: 'dev', up, low };
}

/** Ten sam zapis w drugą stronę, do pola w panelu. */
export function formatTol(tol: DimTol | undefined, s: Settings): string {
  if (!tol) return '';
  if (tol.t === 'fit') return tol.code;
  if (tol.t === 'sym') return `±${plain(tol.v, s)}`;
  const p = pair(tol.up, tol.low, s);
  return `${p.up} ${p.low}`;
}

export const TOL_HELP = 'np. H7, ±0,1 albo +0,2 -0,1';
