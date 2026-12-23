/** Wektory 2D i tolerancje. Moduł nie zna ani dokumentu, ani interfejsu. */
export interface Vec {
  readonly x: number;
  readonly y: number;
}

/** Równość punktów w modelu. Decyzje „pod kursorem” zapadają w pikselach, nie tutaj. */
export const EPS = 1e-9;
export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

export const v = (x: number, y: number): Vec => ({ x, y });
export const add = (a: Vec, b: Vec): Vec => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec, b: Vec): Vec => ({ x: a.x - b.x, y: a.y - b.y });
export const mul = (a: Vec, k: number): Vec => ({ x: a.x * k, y: a.y * k });
export const dot = (a: Vec, b: Vec): number => a.x * b.x + a.y * b.y;
export const cross = (a: Vec, b: Vec): number => a.x * b.y - a.y * b.x;
export const len = (a: Vec): number => Math.hypot(a.x, a.y);
export const dist = (a: Vec, b: Vec): number => Math.hypot(a.x - b.x, a.y - b.y);
export const mid = (a: Vec, b: Vec): Vec => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
export const lerp = (a: Vec, b: Vec, t: number): Vec => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
/** Obrót o 90° w lewo. */
export const perp = (a: Vec): Vec => ({ x: -a.y, y: a.x });
export const angleOf = (a: Vec): number => Math.atan2(a.y, a.x);
export const polar = (p: Vec, angle: number, d: number): Vec => ({
  x: p.x + Math.cos(angle) * d,
  y: p.y + Math.sin(angle) * d,
});

export function norm(a: Vec): Vec {
  const l = len(a);
  return l > 0 ? { x: a.x / l, y: a.y / l } : { x: 0, y: 0 };
}

export const same = (a: Vec, b: Vec, eps = EPS): boolean => Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps;

/** Kąt sprowadzony do [0, 2π). */
export function normAngle(a: number): number {
  const r = a % TAU;
  return r < 0 ? r + TAU : r;
}

/** Tolerancja rosnąca z wielkością współrzędnych: double ma ok. 16 cyfr znaczących. */
export const tolFor = (size: number): number => Math.max(EPS, Math.abs(size) * 1e-14);

/** Rzut p na prostą ab; wynik jako parametr t (0 = a, 1 = b). */
export function projectT(p: Vec, a: Vec, b: Vec): number {
  const d = sub(b, a);
  const l2 = dot(d, d);
  return l2 > 0 ? dot(sub(p, a), d) / l2 : 0;
}
