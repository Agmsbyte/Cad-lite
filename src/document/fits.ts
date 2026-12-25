/**
 * Pasowania ISO 286-1 do 500 mm. Wartości w tabelach są w mikrometrach i pochodzą z normy, nie ze wzorów:
 * wzory dają po zaokrągleniu inne liczby. Czego norma nie podaje, tego nie zgadujemy (null).
 */

const list = (s: string): (number | null)[] => s.split(' ').flatMap((x) => { const [n, k] = x.split('*'); return Array<number | null>(Number(k ?? 1)).fill(n === '-' ? null : Number(n)); });

/** Górne granice przedziałów wymiarów nominalnych; przedział nie obejmuje dolnej granicy. */
const MAIN = [3, 6, 10, 18, 30, 50, 80, 120, 180, 250, 315, 400, 500];
const FINE = [3, 6, 10, 14, 18, 24, 30, 40, 50, 65, 80, 100, 120, 140, 160, 180, 200, 225, 250, 280, 315, 355, 400, 450, 500];

/** Tolerancje podstawowe IT1–IT18, po jednym wierszu na przedział główny. */
const IT = [
  '0.8 1.2 2 3 4 6 10 14 25 40 60 100 140 250 400 600 1000 1400',
  '1 1.5 2.5 4 5 8 12 18 30 48 75 120 180 300 480 750 1200 1800',
  '1 1.5 2.5 4 6 9 15 22 36 58 90 150 220 360 580 900 1500 2200',
  '1.2 2 3 5 8 11 18 27 43 70 110 180 270 430 700 1100 1800 2700',
  '1.5 2.5 4 6 9 13 21 33 52 84 130 210 330 520 840 1300 2100 3300',
  '1.5 2.5 4 7 11 16 25 39 62 100 160 250 390 620 1000 1600 2500 3900',
  '2 3 5 8 13 19 30 46 74 120 190 300 460 740 1200 1900 3000 4600',
  '2.5 4 6 10 15 22 35 54 87 140 220 350 540 870 1400 2200 3500 5400',
  '3.5 5 8 12 18 25 40 63 100 160 250 400 630 1000 1600 2500 4000 6300',
  '4.5 7 10 14 20 29 46 72 115 185 290 460 720 1150 1850 2900 4600 7200',
  '6 8 12 16 23 32 52 81 130 210 320 520 810 1300 2100 3200 5200 8100',
  '7 9 13 18 25 36 57 89 140 230 360 570 890 1400 2300 3600 5700 8900',
  '8 10 15 20 27 40 63 97 155 250 400 630 970 1550 2500 4000 6300 9700',
].map(list) as number[][];

/** Odchyłki podstawowe wałków dla FINE: do h górna ze zmienionym znakiem, od k dolna. */
const SHAFT: Record<string, (number | null)[]> = Object.fromEntries(Object.entries({
  a: '270*2 280 290*2 300*2 310 320 340 360 380 410 460 520 580 660 740 820 920 1050 1200 1350 1500 1650',
  b: '140*2 150*3 160*2 170 180 190 200 220 240 260 280 310 340 380 420 480 540 600 680 760 840',
  c: '60 70 80 95*2 110*2 120 130 140 150 170 180 200 210 230 240 260 280 300 330 360 400 440 480',
  d: '20 30 40 50*2 65*2 80*2 100*2 120*2 145*3 170*3 190*2 210*2 230*2',
  e: '14 20 25 32*2 40*2 50*2 60*2 72*2 85*3 100*3 110*2 125*2 135*2',
  f: '6 10 13 16*2 20*2 25*2 30*2 36*2 43*3 50*3 56*2 62*2 68*2',
  g: '2 4 5 6*2 7*2 9*2 10*2 12*2 14*3 15*3 17*2 18*2 20*2',
  h: '0*25',
  k: '0 1*4 2*6 3*5 4*7 5*2',
  m: '2 4 6 7*2 8*2 9*2 11*2 13*2 15*3 17*3 20*2 21*2 23*2',
  n: '4 8 10 12*2 15*2 17*2 20*2 23*2 27*3 31*3 34*2 37*2 40*2',
  p: '6 12 15 18*2 22*2 26*2 32*2 37*2 43*3 50*3 56*2 62*2 68*2',
  r: '10 15 19 23*2 28*2 34*2 41 43 51 54 63 65 68 77 80 84 94 98 108 114 126 132',
  s: '14 19 23 28*2 35*2 43*2 53 59 71 79 92 100 108 122 130 140 158 170 190 208 232 252',
  t: '-*6 41 48 54 66 75 91 104 122 134 146 166 180 196 218 240 268 294 330 360',
  u: '18 23 28 33*2 41 48 60 70 87 102 124 144 170 190 210 236 258 284 315 350 390 435 490 540',
  v: '-*4 39 47 55 68 81 102 120 146 172 202 228 252 284 310 340 385 425 475 530 595 660',
  x: '20 28 34 40 45 54 64 80 97 122 146 178 210 248 280 310 350 385 425 475 525 590 660 740 820',
  y: '-*5 63 75 94 114 144 174 214 254 300 340 380 425 470 520 580 650 730 820 920 1000',
  z: '26 35 42 50 60 73 88 112 136 172 210 258 310 365 415 465 520 575 640 710 790 900 1000 1100 1250',
}).map(([k, s]) => [k, list(s)]));

/** Pola j i J nie mają wzoru: wałek podaje odchyłkę dolną, otwór górną, osobno dla każdej klasy. */
const J_SHAFT: Record<number, (number | null)[]> = {
  5: list('-2*2 -2 -3 -4 -5 -7 -9 -11 -13 -16 -18 -20'), 6: list('-2*2 -2 -3 -4 -5 -7 -9 -11 -13 -16 -18 -20'),
  7: list('-4*2 -5 -6 -8 -10 -12 -15 -18 -21 -26 -28 -32'), 8: list('-6 -*12'),
};
const J_HOLE: Record<number, (number | null)[]> = {
  6: list('2 5*2 6 8 10 13 16 18 22 25 29 33'), 7: list('4 6 8 10 12 14 18 22 26 30 36 39 43'), 8: list('6 10 12 15 20 24 28 34 41 47 55 60 66'),
};

const LETTERS = 'a b c cd d e ef f fg g h j js k m n p r s t u v x y z za zb zc'.split(' ');
const CODE = /^([A-Za-z]{1,2})(\d{1,2})$/;

export interface FitCode { letters: string; grade: number; hole: boolean }

/** Rozkłada oznaczenie pola, np. H7 albo js6; null, gdy norma takiego nie zna. */
export function parseFit(code: string): FitCode | null {
  const m = CODE.exec(code.trim());
  if (!m) return null;
  const [letters, grade] = [m[1]!, Number(m[2])];
  const hole = letters === letters.toUpperCase();
  return (hole || letters === letters.toLowerCase()) && LETTERS.includes(letters.toLowerCase()) && grade >= 1 && grade <= 18 ? { letters, grade, hole } : null;
}

export interface Limits { up: number; low: number }

/** Odchyłki górna i dolna w milimetrach dla wymiaru nominalnego w milimetrach; null = poza tabelą. */
export function deviations(code: string, mm: number): Limits | null {
  const fit = parseFit(code);
  // Wymiar policzony z rysunku bywa o ułamek nanometra większy od granicy przedziału.
  const size = Math.round(mm * 1e6) / 1e6;
  if (!fit || !(size > 0) || size > 500) return null;
  const { grade, hole } = fit;
  const k = fit.letters.toLowerCase();
  const [i, j] = [MAIN.findIndex((x) => size <= x), FINE.findIndex((x) => size <= x)];
  const it = IT[i]![grade - 1]!;
  const out = (up: number, low: number): Limits => ({ up: up / 1000 + 0, low: low / 1000 + 0 });
  const upper = (es: number) => out(es, es - it);
  const lower = (ei: number) => out(ei + it, ei);

  if (k === 'js') return out(it / 2, -it / 2);
  if (k === 'j') { const v = (hole ? J_HOLE : J_SHAFT)[grade]?.[i]; return v == null ? null : hole ? upper(v) : lower(v); }
  const base = SHAFT[k]?.[j];
  if (base == null) return null;
  // Pól a i b nie stosuje się do najmniejszych wymiarów.
  if ((k === 'a' || k === 'b') && size <= 1) return null;
  if (k <= 'h') return hole ? lower(base) : upper(-base + 0);
  if (!hole) return k === 'k' && (grade < 4 || grade > 7) ? lower(0) : lower(base);

  const small = size <= 3;
  const middle = k === 'k' || k === 'm' || k === 'n';
  const fine = grade <= (middle ? 8 : 7);
  if (k === 'k' && !fine) return small ? upper(0) : null;
  if (k === 'n' && !fine && !small) return size > 1 ? upper(0) : null;
  if (small || !fine) return upper(-base);
  if (grade < 3) return middle ? null : upper(-base);
  // Otwór w dokładniejszej klasie dostaje poprawkę, żeby pasowanie było takie samo jak na zasadzie stałego wałka.
  if (k === 'm' && grade === 6 && size > 250 && size <= 315) return upper(-9);
  return upper(-base + it - IT[i]![grade - 2]!);
}
