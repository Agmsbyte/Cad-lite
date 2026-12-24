import type { Drawing } from '../document/document';
import { type PartsRow, applyParts, blankRow, numbersIn, partsCsv, partsShape, withMissing } from '../document/parts';
import type { PartsEnt } from '../document/types';
import { $, h } from './dom';

/** Okno z treścią wykazu, jak w arkuszu kalkulacyjnym. Zapis jest jednym krokiem cofania. */
export function openParts(doc: Drawing, entity: PartsEnt, say: (m: string) => void, saveCsv: (csv: string) => void): void {
  const box = $<HTMLDialogElement>('parts');
  const space = doc.spaceOf(entity.id) ?? doc.active;
  const onDrawing = numbersIn(doc, space);
  const e = withMissing(entity, onDrawing);
  const titles = e.cols.map((c) => c.title);
  let rows: { from: string | null; cells: string[] }[] = e.rows.map((r) => ({ from: r[0]!.trim(), cells: [...r] }));
  const before = JSON.stringify([titles, rows]);
  let warned = false;

  const info = h('p', { id: 'parts-info', role: 'status' });
  const hint = 'Enter i strzałki przechodzą między wierszami. Możesz wkleić komórki skopiowane z Excela.';
  const tell = (m: string, bad = false) => { info.textContent = m; info.classList.toggle('bad', bad); };
  const body = h('tbody');
  const cell = (i: number, j: number) => body.querySelector<HTMLInputElement>(`input[data-at="${i},${j}"]`);

  const remove = (i: number) => { rows = rows.filter((_, k) => k !== i); render(); cell(Math.min(i, rows.length - 1), 1)?.focus(); };
  const append = (): void => {
    const used = rows.flatMap((r) => (/^\d+$/.test(r.cells[0]!.trim()) ? [Number(r.cells[0])] : []));
    rows.push({ from: null, cells: blankRow(e.cols, String(Math.max(0, ...used) + 1)) });
    render();
    cell(rows.length - 1, 1)?.focus();
  };
  const move = (i: number, j: number) => { const c = cell(i, j); c?.focus(); c?.select(); };

  const onKey = (ev: KeyboardEvent, i: number, j: number): void => {
    if (ev.key === 'Enter') { ev.preventDefault(); if (ev.ctrlKey || ev.metaKey) apply(); else if (i === rows.length - 1) append(); else move(i + 1, j); }
    if (ev.key === 'ArrowDown') { ev.preventDefault(); move(Math.min(i + 1, rows.length - 1), j); }
    if (ev.key === 'ArrowUp') { ev.preventDefault(); move(Math.max(i - 1, 0), j); }
  };
  const onPaste = (ev: ClipboardEvent, i: number, j: number): void => {
    const text = ev.clipboardData?.getData('text/plain').replace(/\r/g, '').replace(/\n$/, '') ?? '';
    if (!/[\t\n]/.test(text)) return;
    ev.preventDefault();
    text.split('\n').forEach((line, di) => {
      while (rows.length <= i + di) rows.push({ from: null, cells: blankRow(e.cols, String(rows.length + 1)) });
      line.split('\t').forEach((s, dj) => { if (j + dj < e.cols.length) rows[i + di]!.cells[j + dj] = s.trim(); });
    });
    render();
    move(i, j);
  };

  function render(): void {
    body.replaceChildren(...rows.map((r, i) => {
      // Pozycji z kółkiem na rysunku nie da się tu usunąć, bo i tak wróciłaby przy następnej zmianie.
      const drawn = r.from !== null && onDrawing.has(r.from);
      return h('tr', {}, ...r.cells.map((c, j) => h('td', {}, h('input', {
        'data-at': `${i},${j}`, value: c, autocomplete: 'off', class: j === 0 || j === 2 ? 'mid' : '', 'aria-label': `${titles[j]}, wiersz ${i + 1}`,
        oninput: (ev: Event) => { r.cells[j] = (ev.target as HTMLInputElement).value; warned = false; },
        onkeydown: (ev: KeyboardEvent) => onKey(ev, i, j), onpaste: (ev: ClipboardEvent) => onPaste(ev, i, j),
      }))), h('td', {}, h('button', {
        type: 'button', class: 'btn', disabled: drawn, 'aria-label': `Usuń wiersz ${i + 1}`, title: drawn ? 'Ten numer jest na rysunku. Usuń najpierw kółko' : 'Usuń wiersz', onclick: () => remove(i),
      }, '×')));
    }));
    tell(rows.length ? hint : 'Wykaz jest pusty. Dodaj wiersz albo ponumeruj części na rysunku komendą POZYCJA.');
  }

  const cols = () => e.cols.map((c, j) => ({ ...c, title: titles[j]!.trim() || c.title }));
  function apply(): void {
    const seen = new Set<string>();
    for (const [i, r] of rows.entries()) {
      const pos = r.cells[0]!.trim();
      const wrong = !pos ? 'Każdy wiersz musi mieć numer pozycji' : seen.has(pos) ? `Numer ${pos} powtarza się` : '';
      if (wrong) { tell(wrong, true); move(i, 0); return; }
      seen.add(pos);
    }
    box.close();
    if (JSON.stringify([titles, rows]) === before && e === entity) return;
    doc.transact('Wykaz części', (tx) => applyParts(doc, tx, entity, rows as PartsRow[], cols()));
    const { layout } = doc;
    const now = doc.entities.get(entity.id);
    if (layout && now?.type === 'parts' && partsShape(now, doc.settings).box.maxY > layout.height) say('Wykaz jest wyższy niż arkusz. Wybierz większy format albo przenieś wykaz na osobny arkusz');
  }

  box.replaceChildren(
    h('h2', { id: 'parts-title', tabIndex: -1, autofocus: true }, 'Wykaz części'),
    h('div', { class: 'body' },
      h('div', { class: 'grid' }, h('table', {},
        h('colgroup', {}, ...e.cols.map((c) => h('col', { style: `width:${Math.max(c.w, 13)}%` })), h('col', { style: 'width:9%' })),
        h('thead', {}, h('tr', {}, ...e.cols.map((c, j) => h('th', {}, h('input', { value: c.title, 'aria-label': `Nagłówek kolumny ${j + 1}`, autocomplete: 'off', class: j === 0 || j === 2 ? 'mid' : '', oninput: (ev: Event) => { titles[j] = (ev.target as HTMLInputElement).value; warned = false; } }))), h('th', { 'aria-label': 'Usuwanie' }))),
        body)),
      info),
    h('div', { class: 'foot' },
      h('button', { type: 'button', class: 'btn', onclick: append }, 'Dodaj wiersz'),
      h('button', { type: 'button', class: 'btn', title: 'Nadaje numery 1, 2, 3… w tej kolejności; kółka na rysunku zmienią się razem z nimi', onclick: () => { rows.forEach((r, i) => { r.cells[0] = String(i + 1); }); render(); } }, 'Ponumeruj po kolei'),
      h('button', { type: 'button', class: 'btn', onclick: () => saveCsv(partsCsv({ cols: cols(), rows: rows.map((r) => r.cells) })) }, 'Zapisz CSV'),
      h('span', { class: 'gap' }),
      h('button', { type: 'button', class: 'btn', onclick: () => box.close() }, 'Anuluj'),
      h('button', { type: 'button', class: 'btn main', onclick: apply }, 'Zapisz')));
  // Esc nie może po cichu skasować wpisanej tabeli.
  box.oncancel = (ev) => {
    if (warned || JSON.stringify([titles, rows]) === before) return;
    ev.preventDefault();
    warned = true;
    tell('Zmiany nie są zapisane. Naciśnij Esc jeszcze raz, żeby je porzucić', true);
  };
  render();
  box.showModal();
  const empty = rows.findIndex((r) => !r.cells[1]!.trim());
  if (rows.length) move(Math.max(empty, 0), 1);
}
