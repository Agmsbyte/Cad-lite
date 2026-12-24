import { Drawing } from '../document/document';
import { SCALES, addLayout, paperName, scaleLabel } from '../document/layout';
import { type Draft, UNIT_MM } from '../document/types';
import { type Underlay, grayed, placeUnderlay, scaleInText } from '../document/underlay';
import { type PdfDrawing, type PdfFile, type PdfPage, readPage } from '../io/pdfRead';
import { sheetPage } from '../io/plot';
import { Bitmaps } from '../render/bitmaps';
import { $, h } from './dom';
import { type OpenPdf, pageImages, pagePicture, renderPage, startPdf } from './pdfClient';
import type { PictureSource } from './pictures';
import { drawPage } from './plotDialog';

const memory = { gray: true, locked: true };
const count = (n: number): string => n.toLocaleString('pl-PL');

/** Czy strona to głównie skan? Wtedy linie nie mają sensu, a obraz pokazuje wszystko. */
function isScan(p: PdfDrawing): boolean {
  const covered = p.images.reduce((n, { m }) => n + Math.abs(m.a * m.d - m.b * m.c), 0) / (p.w * p.h);
  return p.cut || p.drafts.length < 10 || (covered > 0.5 && p.drafts.length < 300);
}

/** Okno wyboru strony, skali i sposobu wstawienia. Zwraca podkład gotowy do wskazania miejsca albo null po anulowaniu. */
export function choosePdf(source: PictureSource, doc: Drawing, say: (m: string) => void): Promise<Underlay | null> {
  const box = $<HTMLDialogElement>('pdf');
  const name = source.name.replace(/\.pdf$/i, '').trim() || 'PDF';
  const onSheet = !!doc.layout;
  return new Promise((done) => {
    let open: OpenPdf | null = null;
    let closed = false;
    let result: Underlay | null = null;
    const finish = () => { closed = true; open?.stop(); bitmaps.close(); box.replaceChildren(); done(result); };
    box.addEventListener('close', finish, { once: true });

    let number = 1;
    let mode: 'lines' | 'image' | null = null;
    let scale: number | 'dim' | null = null;
    const read = new Map<number, PdfDrawing>();
    const canvas = h('canvas', { role: 'img', 'aria-label': 'Podgląd strony PDF' });
    const info = h('p', { id: 'pdf-info', role: 'status' }, 'Wczytuję stronę…');
    const fields = h('div', { class: 'fields' });
    const ok = h('button', { type: 'button', class: 'btn main', disabled: true, onclick: () => void insert() }, 'Wstaw');
    const cancel = h('button', { type: 'button', class: 'btn', onclick: () => box.close() }, 'Anuluj');
    box.replaceChildren(h('h2', { id: 'pdf-title', tabIndex: -1, autofocus: true }, `Podkład PDF: ${name}`), h('div', { class: 'body' }, fields, h('div', { class: 'preview' }, canvas, info)), h('div', { class: 'foot' }, cancel, ok));
    box.showModal();

    const fail = (e: unknown) => {
      if (closed) return;
      box.close();
      say(e instanceof Error ? e.message : 'Nie udało się odczytać pliku PDF');
    };
    const page = async (): Promise<PdfPage> => (await open!.file).doc.getPage(number);
    const factor = (): number => (typeof scale === 'number' ? scale : 1) / UNIT_MM[onSheet ? 'mm' : doc.modelSettings.units];

    // ── Podgląd ───────────────────────────────────────────────────────────
    const bitmaps = new Bitmaps(() => {});
    let turn = 0;
    const draw = async (): Promise<void> => {
      const mine = ++turn;
      const file = await open!.file;
      let p = read.get(number);
      if (!p) {
        ok.disabled = true;
        info.textContent = 'Wczytuję stronę…';
        p = await readPage(open!.lib, file, number);
        read.set(number, p);
      }
      if (closed || mine !== turn) return;
      const auto = isScan(p) ? 'image' : 'lines';
      const shown = mode ?? auto;
      scale ??= onSheet ? 1 : scaleInText(p.drafts) ?? doc.modelSettings.annoScale;
      form(file, p, shown);
      if (shown === 'image') await renderPage(await page(), canvas, 1100);
      else preview(p);
      if (closed || mine !== turn) return;
      describe(p, shown, auto);
      ok.disabled = false;
    };
    const again = () => { draw().catch(fail); };

    const colored = (list: readonly Draft[]): Draft[] => (memory.gray ? grayed(list) : [...list]);
    const preview = (p: PdfDrawing): void => {
      const d = new Drawing();
      let id = 0;
      d.transact('strona', (tx) => {
        const l = addLayout(d, tx, { width: p.w, height: p.h, frame: false }, false);
        id = l.id;
      });
      d.activate(id);
      d.transact('strona', (tx) => {
        // Miejsca obrazów zaznaczamy ramką; prawdziwe obrazy powstają dopiero przy wstawianiu.
        const frames = p.images.map(({ m }): Draft => ({ type: 'polyline', closed: true, color: '#b9b2ab', weight: 0.13, pts: [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => ({ x: m.a * x! + m.c * y! + m.e, y: m.b * x! + m.d * y! + m.f })) }));
        placeUnderlay(d, tx, { name, w: p.w, h: p.h, factor: 1, drafts: [...colored(p.drafts), ...frames], locked: false, calibrate: false }, { x: 0, y: 0 });
      });
      drawPage(canvas, sheetPage(d, d.layouts.get(id)!), bitmaps);
    };

    const describe = (p: PdfDrawing, shown: 'lines' | 'image', auto: 'lines' | 'image'): void => {
      const texts = p.drafts.filter((d) => d.type === 'text').length;
      const size = `${paperName(p.w, p.h)}, ${Math.round(p.w)} × ${Math.round(p.h)} mm.`;
      const what = shown === 'image' ? 'Wstawi się obraz tej strony, bez linii do przyciągania.' : `Można przyciągać do linii. Linie i pola: ${count(p.drafts.length - texts)}, teksty: ${count(texts)}${p.images.length ? `, obrazy: ${count(p.images.length)}` : ''}.`;
      const lost = Object.entries(p.skipped);
      const hint = shown === 'image' ? (auto === 'image' && !mode ? (p.cut ? ' Strona ma za dużo linii.' : ' Ta strona wygląda na skan.') : '')
        : lost.length ? ` Nie da się zamienić na linie: ${lost.map(([k, n]) => `${k} (${n})`).join(', ')}. Pokaże je tylko „Obraz strony”.` : '';
      info.textContent = `${size} ${what}${hint}`;
    };

    // ── Ustawienia ────────────────────────────────────────────────────────
    const form = (file: PdfFile, p: PdfDrawing, shown: 'lines' | 'image'): void => {
      const row = (id: string, label: string, el: HTMLElement) => { el.id = id; return [h('label', { htmlFor: id }, label), el]; };
      const select = (items: readonly (readonly [string, string])[], value: string, set: (v: string) => void) => {
        const s = h('select', { onchange: () => { set(s.value); again(); } }, ...items.map(([k, t]) => h('option', { value: k, selected: k === value }, t)));
        return s;
      };
      const check = (value: boolean, set: (v: boolean) => void) => { const c = h('input', { type: 'checkbox', checked: value, onchange: () => { set(c.checked); again(); } }); return c; };
      const scales = [...new Set([...SCALES, typeof scale === 'number' ? scale : 1])].sort((a, b) => a - b);
      const k = factor();
      const units = onSheet ? 'mm papieru' : doc.modelSettings.units;
      const active = document.activeElement?.id;
      fields.replaceChildren(
        ...(file.pages > 1 ? row('pdf-page', 'Strona', select(Array.from({ length: Math.min(file.pages, 2000) }, (_, i) => [String(i + 1), `${i + 1} z ${file.pages}`] as const), String(number), (v) => { number = Number(v); mode = null; if (!onSheet) scale = null; })) : []),
        ...row('pdf-mode', 'Wstaw jako', select([['lines', 'Linie'], ['image', 'Obraz strony']], shown, (v) => { mode = v as typeof mode; })),
        ...row('pdf-scale', 'Skala', select([['dim', 'Według znanego wymiaru'], ...scales.map((s) => [String(s), scaleLabel(s)] as const)], String(scale), (v) => { scale = v === 'dim' ? 'dim' : Number(v); })),
        ...(scale === 'dim' ? [h('span', {}), h('small', {}, 'Po wstawieniu wskażesz dwa punkty i podasz odległość')] : [h('span', {}), h('small', {}, `W rysunku: ${count(Math.round(p.w * k * 100) / 100)} × ${count(Math.round(p.h * k * 100) / 100)} ${units}`)]),
        ...row('pdf-gray', 'Wyszarzony', check(memory.gray, (v) => { memory.gray = v; })),
        ...row('pdf-lock', 'Zablokowany', check(memory.locked, (v) => { memory.locked = v; })));
      if (active) document.getElementById(active)?.focus();
    };

    const insert = async (): Promise<void> => {
      try {
        const file = await open!.file;
        const p = read.get(number)!;
        const lines = (mode ?? (isScan(p) ? 'image' : 'lines')) === 'lines';
        ok.disabled = true;
        info.textContent = lines ? 'Zamieniam stronę na linie…' : 'Rysuję stronę w pełnej rozdzielczości…';
        const title = file.pages > 1 ? `${name} s. ${number}` : name;
        const base = { name: title, w: p.w, h: p.h, factor: factor(), locked: memory.locked, calibrate: scale === 'dim', ...(memory.gray && { fade: 0.5 }) };
        if (lines) {
          const images = await pageImages(open!.lib, await page(), p, title);
          if (images.lost) say(`Nie wczytano obrazów z PDF: ${images.lost}`);
          if (closed) return;
          result = { ...base, drafts: [...colored(p.drafts), ...images.drafts.map((d) => (d.type === 'image' && memory.gray ? { ...d, fade: 0.5 } : d))] };
        } else {
          const picture = await pagePicture(await page(), `${title}.png`);
          if (closed) return;
          result = { ...base, drafts: null, picture };
        }
        box.close();
      } catch (e) { fail(e); }
    };

    startPdf(source.data).then((o) => { open = o; if (closed) { o.stop(); return; } again(); }, fail);
  });
}
