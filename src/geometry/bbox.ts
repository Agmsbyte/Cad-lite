import type { Vec } from './vec';

export interface BBox {
  minX: number; minY: number; maxX: number; maxY: number;
}

export const emptyBox = (): BBox => ({ minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
export const isEmpty = (b: BBox): boolean => !(b.minX <= b.maxX && b.minY <= b.maxY);

export function grow(b: BBox, p: Vec): BBox {
  if (p.x < b.minX) b.minX = p.x;
  if (p.y < b.minY) b.minY = p.y;
  if (p.x > b.maxX) b.maxX = p.x;
  if (p.y > b.maxY) b.maxY = p.y;
  return b;
}

export function boxOf(points: Iterable<Vec>): BBox {
  const b = emptyBox();
  for (const p of points) grow(b, p);
  return b;
}

export const union = (a: BBox, b: BBox): BBox => ({
  minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY),
  maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY),
});

export const inflate = (b: BBox, d: number): BBox => ({ minX: b.minX - d, minY: b.minY - d, maxX: b.maxX + d, maxY: b.maxY + d });
export const overlaps = (a: BBox, b: BBox): boolean =>
  a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
export const containsBox = (outer: BBox, b: BBox): boolean =>
  outer.minX <= b.minX && outer.minY <= b.minY && outer.maxX >= b.maxX && outer.maxY >= b.maxY;
export const containsPoint = (b: BBox, p: Vec): boolean => p.x >= b.minX && p.x <= b.maxX && p.y >= b.minY && p.y <= b.maxY;
export const boxCenter = (b: BBox): Vec => ({ x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 });
