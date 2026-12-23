import type { BBox } from '../geometry/bbox';
import type { Vec } from '../geometry/vec';

/** Kamera 2D. Skala = piksele CSS na jednostkę rysunku; oś Y rysunku rośnie w górę. */
export class View {
  center: Vec = { x: 0, y: 0 };
  scale = 1;
  width = 800;
  height = 600;
  private past: { center: Vec; scale: number }[] = [];

  toScreen(p: Vec): Vec {
    return { x: (p.x - this.center.x) * this.scale + this.width / 2, y: this.height / 2 - (p.y - this.center.y) * this.scale };
  }

  toWorld(p: Vec): Vec {
    return { x: (p.x - this.width / 2) / this.scale + this.center.x, y: (this.height / 2 - p.y) / this.scale + this.center.y };
  }

  box(): BBox {
    const w = this.width / 2 / this.scale;
    const h = this.height / 2 / this.scale;
    return { minX: this.center.x - w, maxX: this.center.x + w, minY: this.center.y - h, maxY: this.center.y + h };
  }

  /** Powiększenie z zachowaniem punktu pod kursorem. */
  zoomAt(screen: Vec, factor: number): void {
    const before = this.toWorld(screen);
    this.scale = Math.min(1e7, Math.max(1e-7, this.scale * factor));
    const after = this.toWorld(screen);
    this.center = { x: this.center.x + before.x - after.x, y: this.center.y + before.y - after.y };
  }

  pan(dx: number, dy: number): void {
    this.center = { x: this.center.x - dx / this.scale, y: this.center.y + dy / this.scale };
  }

  fit(b: BBox, margin = 0.06): void {
    this.remember();
    const w = Math.max(b.maxX - b.minX, 1e-6);
    const h = Math.max(b.maxY - b.minY, 1e-6);
    this.center = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
    this.scale = Math.min(1e7, Math.min(this.width / w, this.height / h) * (1 - 2 * margin));
  }

  remember(): void {
    this.past.push({ center: this.center, scale: this.scale });
    if (this.past.length > 30) this.past.shift();
  }

  previous(): boolean {
    const p = this.past.pop();
    if (!p) return false;
    this.center = p.center;
    this.scale = p.scale;
    return true;
  }

  /** Po zmianie zakładki poprzednie widoki dotyczą czego innego. */
  forget(): void { this.past = []; }

  /** Odstęp siatki: potęga dziesiątki, gęstość co najmniej 9 pikseli. */
  gridStep(): number {
    return 10 ** Math.ceil(Math.log10(9 / this.scale));
  }
}
