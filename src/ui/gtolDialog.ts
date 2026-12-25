import type { Drawing } from '../document/document';
import { boundsOf } from '../document/entity';
import { GEO, checkRow, isDatum, isFrame, joinValue, splitValue } from '../document/gtol';
import { leaderShape } from '../document/leader';
import { textStrokes } from '../document/strokeFont';
import { DEFAULT_SETTINGS, type FrameRow, type GeoKind, type LeaderEnt } from '../document/types';
import type { Curve } from '../geometry/curves';
import type { Vec } from '../geometry/vec';
import { $, h } from './dom';

const NS = 'http://www.w3.org/2000/svg';
const KINDS = Object.keys(GEO) as GeoKind[];
const MODS: [string, string][] = [['', 'bez warunku'], ['M', 'Ⓜ maksimum materiału'], ['L', 'Ⓛ minimum materiału'], ['P', 'Ⓟ pole wystające'], ['F', 'Ⓕ stan swobodny']];

/** Kreski w układzie z osią y w górę jako rysunek SVG. */
function drawing(curves: readonly Curve[], fills: readonly (readonly Vec[])[], lines: readonly (readonly Vec[])[], box: { x: number; y: number; w: number; h: number }, cls: string): SVGSVGElement {
  const n = (x: number) => x.toFixed(3);
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `${n(box.x)} ${n(-box.y - box.h)} ${n(box.w)} ${n(box.h)}`);
  svg.setAttribute('class', cls);
  svg.setAttribute('preserveAspectRatio', 'xMinYMid meet');
  svg.setAttribute('aria-hidden', 'true');
  const add = (d: string, fill: boolean) => { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); if (fill) p.setAttribute('class', 'full'); svg.append(p); };
  const at = (x: number, y: number) => `${n(x)} ${n(-y)}`;
  add([...curves.map((c) => {
    if (c.t === 'seg') return `M${at(c.a.x, c.a.y)}L${at(c.b.x, c.b.y)}`;
    const p = (a: number) => at(c.c.x + c.r * Math.cos(a), c.c.y + c.r * Math.sin(a));
    const half = `A${n(c.r)} ${n(c.r)} 0 0 ${c.sweep > 0 ? 0 : 1} `;
    return `M${p(c.a0)}${half}${p(c.a0 + c.sweep / 2)}${half}${p(c.a0 + c.sweep)}`;
  }), ...lines.map((l) => `M${l.map((p) => at(p.x, p.y)).join('L')}`)].join(''), false);
  if (fills.length) add(fills.map((f) => `M${f.map((p) => at(p.x, p.y)).join('L')}Z`).join(''), true);
  return svg;
}

export const geoIcon = (k: GeoKind): SVGSVGElement => drawing(GEO[k].curves, GEO[k].fills ?? [], [], { x: -1, y: -1, w: 2, h: 2 }, 'geo');

interface Edit { kind: GeoKind; dia: boolean; value: string; mod: string; refs: string[] }

/** Okno z treścią ramki tolerancji. done dostaje gotowe wiersze i dopisek. */
export function openFrame(doc: Drawing, now: LeaderEnt | null, done: (rows: FrameRow[], note: string) => void): void {
  const box = $<HTMLDialogElement>('gtol');
  const rows: Edit[] = now && isFrame(now)
    ? now.frame.rows.map((r) => ({ kind: r.kind, ...splitValue(r.value), refs: [0, 1, 2].map((i) => r.refs[i] ?? '') }))
    : [{ kind: 'square', dia: false, value: '', mod: '', refs: ['', '', ''] }];
  let active = 0;
  const known = [...new Set(doc.spaces.flatMap((s) => [...doc.entitiesOf(s).values()]).flatMap((e) => (isDatum(e) ? [e.text] : [])))].sort();

  const kinds = h('div', { class: 'kinds', role: 'radiogroup', 'aria-label': 'Rodzaj tolerancji' });
  const list = h('div', { class: 'lines' });
  const view = h('div', { class: 'preview', 'aria-label': 'Podgląd ramki' });
  const info = h('p', { id: 'gtol-info', role: 'status' });
  const note = h('input', { id: 'gtol-note', value: now?.text ?? '', placeholder: 'np. 4×', autocomplete: 'off', oninput: () => preview() });

  const data = (): FrameRow[] => rows.map((r) => {
    const g = GEO[r.kind];
    const refs = g.refs === 'none' ? [] : r.refs.map((x) => x.trim().toUpperCase()).filter(Boolean);
    return { kind: r.kind, value: joinValue({ ...r, dia: r.dia && g.dia }, doc.settings), refs };
  });

  function preview(): void {
    const e = { id: 0, layer: '', color: null, linetype: null, weight: null, type: 'leader', tips: [{ x: 0, y: 0 }], at: { x: 0, y: 0 }, text: note.value.trim(), look: 'frame', frame: { rows: data().map((r) => ({ ...r, value: r.value || ' ' })) } } as LeaderEnt;
    const s = leaderShape(e, { ...DEFAULT_SETTINGS, annoScale: 1 });
    const b = boundsOf(e, { ...doc.contextOf(0), settings: DEFAULT_SETTINGS });
    const w = Math.max(b.maxX - b.minX, 70);
    view.replaceChildren(drawing(s.curves, s.fills, s.extra!.flatMap(textStrokes), { x: b.minX - 1, y: b.minY - 1, w: w + 2, h: b.maxY - b.minY + 2 }, 'frame'));
    info.textContent = ''; info.classList.remove('bad');
  }

  function apply(): void {
    const out = data();
    const wrong = out.findIndex((r) => checkRow(r));
    if (wrong >= 0) {
      const m = checkRow(out[wrong]!)!;
      info.textContent = rows.length > 1 ? `Wiersz ${wrong + 1}: ${m[0]!.toLowerCase()}${m.slice(1)}` : m;
      info.classList.add('bad');
      active = wrong; paint();
      list.querySelector<HTMLInputElement>(`[data-at="${wrong},${/baz/i.test(m) ? 'ref0' : 'value'}"]`)?.focus();
      return;
    }
    box.close();
    done(out, note.value.trim());
  }

  /** Zaznaczenia bez przebudowy pól, żeby nie gubić kursora. */
  function paint(): void {
    for (const b of kinds.children) b.setAttribute('aria-checked', String((b as HTMLElement).dataset['kind'] === rows[active]!.kind));
    [...list.children].forEach((l, i) => l.classList.toggle('on', i === active && rows.length > 1));
  }

  function render(): void {
    list.replaceChildren(...rows.map((r, i) => {
      const g = GEO[r.kind];
      const act = { onfocus: () => { active = i; paint(); }, onkeydown: (ev: KeyboardEvent) => { if (ev.key === 'Enter') { ev.preventDefault(); apply(); } } };
      const field = (label: string, input: HTMLElement) => h('label', {}, h('span', {}, label), input);
      const dia = h('button', { type: 'button', class: 'btn dia', disabled: !g.dia, 'aria-pressed': String(r.dia && g.dia), title: g.dia ? 'Pole tolerancji w kształcie walca' : `${g.label} nie ma pola w kształcie walca`, onclick: () => { r.dia = !r.dia; active = i; render(); } }, 'Ø');
      return h('div', { class: 'line' },
        h('button', { type: 'button', class: 'btn pick', title: `${g.label}. Rodzaj wybierz powyżej`, 'aria-label': `Wiersz ${i + 1}: ${g.label}`, onclick: () => { active = i; paint(); } }, geoIcon(r.kind)),
        field('Walec', dia),
        field('Wartość', h('input', { 'data-at': `${i},value`, value: r.value, inputMode: 'decimal', placeholder: '0,05', autocomplete: 'off', oninput: (ev: Event) => { r.value = (ev.target as HTMLInputElement).value; preview(); }, ...act })),
        field('Warunek', h('select', { onchange: (ev: Event) => { r.mod = (ev.target as HTMLSelectElement).value; preview(); }, ...act }, ...MODS.map(([v, t]) => h('option', { value: v, selected: v === r.mod }, t)), ...(MODS.some(([v]) => v === r.mod) ? [] : [h('option', { value: r.mod, selected: true }, r.mod)]))),
        ...[0, 1, 2].map((k) => field(`Baza ${k + 1}`, h('input', { 'data-at': `${i},ref${k}`, value: g.refs === 'none' ? '' : r.refs[k]!, class: 'mid', disabled: g.refs === 'none', placeholder: k === 0 && g.refs === 'need' ? known[0] ?? 'A' : '', autocomplete: 'off', title: g.refs === 'none' ? `${g.label} nie odnosi się do bazy` : 'Litera bazy; baza wspólna to np. A-B', oninput: (ev: Event) => { r.refs[k] = (ev.target as HTMLInputElement).value; preview(); }, ...act }))),
        h('button', { type: 'button', class: 'btn drop', disabled: rows.length === 1, 'aria-label': `Usuń wiersz ${i + 1}`, title: 'Usuń wiersz', onclick: () => { rows.splice(i, 1); active = Math.min(active, rows.length - 1); render(); } }, '×'));
    }));
    paint();
    preview();
  }

  kinds.append(...KINDS.map((k) => h('button', { type: 'button', role: 'radio', 'data-kind': k, onclick: () => { rows[active]!.kind = k; const at = active; render(); active = at; paint(); list.querySelector<HTMLInputElement>(`[data-at="${at},value"]`)?.focus(); } }, geoIcon(k), GEO[k].label)));
  const more = () => { rows.push({ kind: rows[active]!.kind, dia: rows[active]!.dia, value: '', mod: '', refs: [...rows[active]!.refs] }); active = rows.length - 1; render(); list.querySelector<HTMLInputElement>(`[data-at="${active},value"]`)?.focus(); };
  box.replaceChildren(
    h('h2', { id: 'gtol-title', tabIndex: -1 }, 'Tolerancja kształtu i położenia'),
    h('div', { class: 'body' }, kinds, list, h('div', { class: 'under' }, h('label', { htmlFor: 'gtol-note' }, 'Dopisek nad ramką'), note), view, info),
    h('div', { class: 'foot' },
      h('button', { type: 'button', class: 'btn', onclick: more }, 'Dodaj wiersz'), h('span', { class: 'gap' }),
      h('button', { type: 'button', class: 'btn', onclick: () => box.close() }, 'Anuluj'),
      h('button', { type: 'button', class: 'btn main', onclick: apply }, now ? 'Zapisz' : 'Wstaw')));
  render();
  box.showModal();
  list.querySelector<HTMLInputElement>('[data-at="0,value"]')?.select();
}
