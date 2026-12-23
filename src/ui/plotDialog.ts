import type { Drawing } from '../document/document';
import { boxCenter } from '../geometry/bbox';
import { PAPERS, type PlotOptions, SCALES, fitScale, layoutPage, scaleLabel, writePdf } from '../io/plot';
import type { View } from '../interaction/view';
import { $, h } from './dom';
import { saveFile } from './files';

const today = (): string => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

const memory = { paper: 'A3', landscape: true, mono: false, frame: true, author: '', area: 'all' };

/** Okno wydruku. Podgląd rysuje dokładnie tę stronę, która trafi do pliku. */
export function openPlot(doc: Drawing, view: View, title: string, say: (m: string) => void): void {
  const box = $<HTMLDialogElement>('plot');
  const canvas = h('canvas', { role: 'img', 'aria-label': 'Podgląd strony' });
  const info = h('p', {});
  let scale = 0;

  const options = (): PlotOptions => {
    const ext = doc.extents();
    return {
      ...memory, scale: scale || fitScale(doc, memory),
      center: memory.area === 'view' || !ext ? view.center : boxCenter(ext),
      title: titleInput.value, date: today(),
    };
  };
  const field = (id: string, label: string, el: HTMLElement) => { el.id = id; return [h('label', { htmlFor: id }, label), el]; };
  const select = (items: readonly (readonly [string, string])[], value: string, set: (v: string) => void) => {
    const s = h('select', { onchange: () => { set(s.value); draw(); } }, ...items.map(([k, t]) => h('option', { value: k, selected: k === value }, t)));
    return s;
  };
  const check = (value: boolean, set: (v: boolean) => void) => { const c = h('input', { type: 'checkbox', checked: value, onchange: () => { set(c.checked); draw(); } }); return c; };
  const titleInput = h('input', { value: title, maxlength: 80, oninput: () => draw() });
  const author = h('input', { value: memory.author, maxlength: 60, oninput: () => { memory.author = author.value; draw(); } });

  const draw = (): void => {
    const o = options();
    const page = layoutPage(doc, o);
    const w = 1100;
    const k = w / page.width;
    canvas.width = w;
    canvas.height = Math.round(page.height * k);
    const g = canvas.getContext('2d')!;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.lineCap = 'round';
    const y = (n: number) => (page.height - n) * k;
    for (const f of page.fills) {
      g.fillStyle = f.color;
      g.beginPath();
      for (const p of f.polys) { for (let i = 0; i < p.length; i += 2) g[i ? 'lineTo' : 'moveTo'](p[i]! * k, y(p[i + 1]!)); g.closePath(); }
      g.fill();
    }
    let style = '';
    for (const l of page.lines) {
      const next = `${l.color}${l.weight}`;
      if (next !== style) { if (style) g.stroke(); style = next; g.strokeStyle = l.color; g.lineWidth = Math.max(0.7, l.weight * k); g.beginPath(); }
      g.moveTo(l.x1 * k, y(l.y1)); g.lineTo(l.x2 * k, y(l.y2));
    }
    if (style) g.stroke();
    info.textContent = `${o.paper} ${o.landscape ? 'poziomo' : 'pionowo'}, ${page.width} × ${page.height} mm, skala ${scaleLabel(o.scale)}`;
  };

  const ok = h('button', {
    type: 'button', class: 'btn main', onclick: async () => {
      ok.disabled = true;
      const pdf = await writePdf(layoutPage(doc, options()), titleInput.value || title);
      say(await saveFile(`${title || 'rysunek'}.pdf`, pdf));
      ok.disabled = false;
      box.close();
    },
  }, 'Zapisz PDF');

  box.replaceChildren(
    h('h2', { id: 'plot-title' }, 'Wydruk do PDF'),
    h('div', { class: 'body' },
      h('div', { class: 'fields' },
        ...field('pl-paper', 'Format', select(Object.keys(PAPERS).map((p) => [p, p] as const), memory.paper, (v) => { memory.paper = v; })),
        ...field('pl-dir', 'Orientacja', select([['h', 'Pozioma'], ['v', 'Pionowa']], memory.landscape ? 'h' : 'v', (v) => { memory.landscape = v === 'h'; })),
        ...field('pl-scale', 'Skala', select([['0', 'Dopasuj do kartki'], ...SCALES.map((s) => [String(s), scaleLabel(s)] as const)], '0', (v) => { scale = Number(v); })),
        ...field('pl-area', 'Środek', select([['all', 'Cały rysunek'], ['view', 'Bieżący widok']], memory.area, (v) => { memory.area = v; })),
        ...field('pl-frame', 'Ramka i tabelka', check(memory.frame, (v) => { memory.frame = v; })),
        ...field('pl-mono', 'Tylko czarny', check(memory.mono, (v) => { memory.mono = v; })),
        ...field('pl-name', 'Tytuł', titleInput), ...field('pl-author', 'Autor', author)),
      h('div', { class: 'preview' }, canvas, info)),
    h('div', { class: 'foot' }, h('button', { type: 'button', class: 'btn', onclick: () => box.close() }, 'Anuluj'), ok));
  box.showModal();
  draw();
}
