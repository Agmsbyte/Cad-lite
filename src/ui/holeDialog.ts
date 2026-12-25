import { describeHole } from '../document/features';
import { SCREWS, THREADS, drillDepth } from '../document/screws';
import type { Vec } from '../geometry/vec';
import type { HoleSpec } from '../kernel/protocol';
import { $, h } from './dom';

type Kind = 'tap' | 'clear' | 'plain';
type Head = '' | 'bore' | 'sink';
export interface HoleState { kind: Kind; size: string; fit: 0 | 1 | 2; d: string; through: boolean; depth: string; flat: boolean; length: string; head: Head; headD: string; headH: string }

const text = (n: number): string => String(Number(n.toFixed(3))).replace('.', ',');
const value = (s: string): number => (s.trim() === '' ? NaN : Number(s.trim().replace(',', '.')));

/** Ostatnio ustawiony otwór; następne otwarcie okna zaczyna od niego. */
let last: HoleState = { kind: 'tap', size: 'M8', fit: 1, d: '6,8', through: true, depth: '20', flat: false, length: '', head: '', headD: '', headH: '' };

type Change = 'size' | 'fit' | 'head' | 'headH' | 'length' | 'through';
/** Uzupełnia pola wartościami z norm po zmianie jednego z nich; użytkownik może je potem poprawić. */
export function fillHole(s: HoleState, what: Change): HoleState {
  const screw = SCREWS.find((x) => x.name === s.size.split('×')[0]);
  const thread = s.kind === 'tap' ? THREADS.find((x) => x.name === s.size) : undefined;
  let out = s;
  if ((what === 'size' || what === 'fit') && s.kind !== 'plain') out = { ...out, d: text(thread ? thread.drill : screw!.clear[s.fit]) };
  if (what === 'head' || (what === 'size' && s.kind !== 'plain')) {
    const [d, deep] = s.head === 'bore' ? screw?.bore ?? [] : s.head === 'sink' ? [screw?.sink] : [];
    out = { ...out, headD: d ? text(d) : '', headH: deep ? text(deep) : '' };
  }
  // Otwór pod gwint wierci się głębiej niż sam gwint, a gwint zaczyna się pod pogłębieniem walcowym.
  const length = value(out.length);
  if (thread && !out.through && length > 0) out = { ...out, depth: text(drillDepth(length, thread.pitch) + (out.head === 'bore' ? value(out.headH) || 0 : 0)) };
  return out;
}

/** Stan okna dla otworu, który już jest. Średnica z tabeli otworów pod śruby wraca jako otwór pod śrubę, żeby dało się zmienić samą śrubę. */
export function stateOf(spec: HoleSpec): HoleState {
  const base = { flat: !!spec.flat, through: spec.depth === null, depth: spec.depth === null ? '' : text(spec.depth), head: spec.head?.kind ?? '' as Head, headD: spec.head ? text(spec.head.d) : '', headH: spec.head?.kind === 'bore' ? text(spec.head.depth) : '', d: text(spec.d) };
  const size = spec.thread && THREADS.find((t) => t.name === spec.thread!.name);
  if (size) return { ...base, kind: 'tap', size: size.name, fit: 1, length: spec.thread!.length === null ? '' : text(spec.thread!.length) };
  for (const fit of [1, 0, 2] as const) { const s = SCREWS.find((x) => Math.abs(x.clear[fit] - spec.d) < 1e-6); if (s) return { ...base, kind: 'clear', size: s.name, fit, length: '' }; }
  // Średnica wiertła pod gwint: gdyby otwór miał być gwintowany, rozmiar już czeka.
  const drill = THREADS.find((t) => Math.abs(t.drill - spec.d) < 0.06 && !t.fine) ?? THREADS.find((t) => Math.abs(t.drill - spec.d) < 0.06);
  return { ...base, kind: 'plain', size: drill?.name ?? 'M8', fit: 1, length: '' };
}

/** Gotowy opis otworu w milimetrach albo powód, dla którego jeszcze go nie ma. */
export function specOf(s: HoleState): HoleSpec | { wrong: string; at: string } {
  const [d, depth, length, hd, hh] = [s.d, s.depth, s.length, s.headD, s.headH].map(value) as [number, number, number, number, number];
  if (!(d > 0)) return { wrong: 'Wpisz średnicę otworu', at: 'd' };
  const thread = s.kind === 'tap' ? THREADS.find((t) => t.name === s.size)! : null;
  if (thread && !(d < thread.d)) return { wrong: `Wiertło pod ${thread.name} musi być mniejsze niż ${text(thread.d)} mm`, at: 'd' };
  if (!s.through && !(depth > 0)) return { wrong: 'Wpisz głębokość otworu', at: 'depth' };
  if (thread && s.length.trim() && !(length > 0)) return { wrong: 'Długość gwintu musi być większa od zera', at: 'length' };
  if (s.head && !(hd > d)) return { wrong: 'Pogłębienie musi być szersze od otworu', at: 'headD' };
  if (s.head === 'bore' && !(hh > 0)) return { wrong: 'Wpisz głębokość pogłębienia', at: 'headH' };
  const deep = s.head === 'bore' ? hh : s.head === 'sink' ? (hd - d) / 2 : 0;
  if (!s.through && deep >= depth) return { wrong: 'Otwór musi być głębszy od pogłębienia', at: 'depth' };
  // Gwint liczy się od powierzchni, a pod pogłębieniem walcowym od jego dna.
  const room = depth - (s.head === 'bore' ? hh : 0);
  if (thread && !s.through && length > room + 1e-9) return { wrong: `Na gwint zostaje ${text(room)} mm. Skróć go albo pogłęb otwór`, at: 'length' };
  return {
    d, depth: s.through ? null : depth, ...(!s.through && s.flat && { flat: true as const }), ...(thread && { thread: { name: thread.name, d: thread.d, core: d, length: s.length.trim() && (s.through || length < room - 1e-9) ? length : null } }),
    ...(s.head && { head: { kind: s.head, d: hd, depth: deep } }),
  };
}

const NS = 'http://www.w3.org/2000/svg';
/** Przekrój otworu: materiał z kreskowaniem, a gwint cienkimi liniami, tak jak na rysunku. */
function drawing(s: HoleSpec): SVGSVGElement {
  const [r, R] = [s.d / 2, Math.max(s.d, s.thread?.d ?? 0, s.head?.d ?? 0) / 2];
  const deep = s.head?.depth ?? 0;
  const tip = s.flat ? 0 : r / Math.sqrt(3);
  const [w, low] = [R * 2 + s.d * 0.9, s.depth === null ? Math.max(s.d * 2.2, deep + s.d * 1.6, (s.thread?.length ?? 0) + deep + s.d * 0.7) : s.depth + tip + s.d * 0.7];
  const top = s.head ? s.head.d / 2 : r;
  const half: Vec[] = [{ x: top, y: 0 }, ...(s.head?.kind === 'bore' ? [{ x: top, y: deep }, { x: r, y: deep }] : s.head ? [{ x: r, y: deep }] : []), ...(s.depth === null ? [{ x: r, y: low }] : [{ x: r, y: s.depth }, { x: 0, y: s.depth + tip }])];
  const n = (x: number) => x.toFixed(3);
  const line = (p: readonly Vec[], k = 1) => p.map((q, i) => `${i ? 'L' : 'M'}${n(q.x * k)} ${n(q.y)}`).join('');
  const side = (k: 1 | -1) => `${line([{ x: w, y: 0 }, ...half, ...(s.depth === null ? [] : [{ x: 0, y: low }]), { x: w, y: low }], k)}Z`;
  const svg = document.createElementNS(NS, 'svg');
  const pad = s.d * 0.12;
  svg.setAttribute('viewBox', `${n(-w - pad)} ${n(-pad)} ${n(2 * (w + pad))} ${n(low + 2 * pad)}`);
  svg.setAttribute('aria-hidden', 'true');
  const gap = (low + w) / 22;
  svg.innerHTML = `<defs><pattern id="hole-hatch" patternUnits="userSpaceOnUse" width="${n(gap)}" height="${n(gap)}" patternTransform="rotate(-45)"><path d="M0 0H${n(gap)}" class="thin"/></pattern></defs>`;
  const path = (d: string, cls: string) => { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); p.setAttribute('class', cls); svg.append(p); };
  path(side(1) + side(-1), 'solid');
  path([1, -1].map((k) => line([{ x: w, y: 0 }, ...half], k)).join(''), 'edge');
  // Krawędzie widoczne za płaszczyzną przekroju: dno pogłębienia i wejście stożka.
  path([...(s.head ? [deep] : []), ...(s.depth === null ? [] : [s.depth]), 0].map((y) => { const x = y === 0 ? top : y === deep && s.head?.kind === 'bore' ? top : r; return `M${n(-x)} ${n(y)}H${n(x)}`; }).join(''), 'edge');
  if (s.thread) {
    const t = s.thread.d / 2;
    // Pod pogłębieniem stożkowym linia zaczyna się tam, gdzie stożek ma średnicę gwintu.
    const from = s.head?.kind === 'sink' ? Math.max(0, deep - (t - r)) : deep;
    const end = s.thread.length === null ? s.depth ?? low : Math.min((s.head?.kind === 'bore' ? deep : 0) + s.thread.length, s.depth ?? low);
    path([1, -1].map((k) => `M${n(k * t)} ${n(from)}V${n(end)}`).join(''), 'thin');
    if (s.thread.length !== null) path(`M${n(-t)} ${n(end)}H${n(t)}`, 'edge');
  }
  path(`M0 ${n(-pad)}V${n(low + pad)}`, 'axis');
  return svg;
}

/** Okno z wymiarami otworu; done dostaje je w milimetrach. now to otwór, który się zmienia; all mówi, czy zmienić też takie same. */
export function openHole(done: (spec: HoleSpec, all: boolean) => void, now?: { spec: HoleSpec; text: string; count: number }): void {
  const box = $<HTMLDialogElement>('hole');
  let s = now ? stateOf(now.spec) : last;
  const every = h('input', { id: 'hole-all', type: 'checkbox', checked: true });
  const form = h('div', { class: 'fields' });
  const view = h('div', { class: 'preview' });
  const info = h('p', { id: 'hole-info', role: 'status' });
  const kinds = h('div', { class: 'kinds', role: 'radiogroup', 'aria-label': 'Rodzaj otworu' });
  const set = (patch: Partial<HoleState>, norm?: Change) => { s = { ...s, ...patch }; if (norm) s = fillHole(s, norm); render(); };

  function preview(): void {
    const spec = specOf(s);
    info.classList.remove('bad');
    if ('wrong' in spec) { info.textContent = spec.wrong; view.classList.add('off'); return; }
    view.classList.remove('off');
    view.replaceChildren(drawing(spec));
    info.textContent = `Na rysunku: ${describeHole({ kind: 'hole', at: { x: 0, y: 0, z: 0 }, dir: { x: 0, y: 0, z: -1 }, ...spec }, 1, ',')}`;
  }
  const number = (key: 'd' | 'depth' | 'length' | 'headD' | 'headH', label: string, opt: { disabled?: boolean; hint?: string } = {}) => [h('label', { htmlFor: `hole-${key}` }, label), h('input', {
    id: `hole-${key}`, value: opt.disabled ? '' : s[key], inputMode: 'decimal', autocomplete: 'off', disabled: opt.disabled, placeholder: opt.hint ?? '',
    oninput: (e: Event) => {
      s = { ...s, [key]: (e.target as HTMLInputElement).value };
      if (key === 'length' || key === 'headH') { s = fillHole(s, key); const field = document.getElementById('hole-depth') as HTMLInputElement | null; if (field && !field.disabled) field.value = s.depth; }
      preview();
    },
    onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); apply(); } },
  })];
  const choice = <T extends string>(id: string, label: string, now: T, options: readonly (readonly [T, string])[], pick: (v: T) => void) => [h('label', { htmlFor: id }, label), h('select', { id, onchange: (e: Event) => pick((e.target as HTMLSelectElement).value as T) }, ...options.map(([v, t]) => h('option', { value: v, selected: v === now }, t)))];

  function render(): void {
    const active = document.activeElement?.id;
    kinds.replaceChildren(...([['tap', 'Gwintowany'], ['clear', 'Przelotowy pod śrubę'], ['plain', 'Zwykły']] as const).map(([k, label]) => h('button', {
      type: 'button', role: 'radio', 'aria-checked': String(s.kind === k), 'data-kind': k,
      onclick: () => set({ kind: k, size: k === 'clear' ? s.size.split('×')[0]! : s.size, ...(k !== 'tap' && { length: '' }) }, k === 'plain' ? undefined : 'size'),
    }, label)));
    const sizes = s.kind === 'tap' ? THREADS.map((t) => [t.name, t.fine ? t.name : `${t.name} (skok ${text(t.pitch)})`] as const) : SCREWS.map((x) => [x.name, x.name] as const);
    const through = h('input', { id: 'hole-through', type: 'checkbox', checked: s.through, onchange: () => { set({ through: through.checked }, 'through'); if (!through.checked) $<HTMLInputElement>('hole-depth').select(); } });
    const level = h('input', { id: 'hole-flat', type: 'checkbox', checked: s.flat, onchange: () => set({ flat: level.checked }) });
    form.replaceChildren(
      ...(s.kind === 'plain' ? [] : choice('hole-size', s.kind === 'tap' ? 'Gwint' : 'Śruba', s.size, sizes, (size) => set({ size }, 'size'))),
      ...(s.kind === 'clear' ? choice('hole-fit', 'Luz', String(s.fit), [['0', 'dokładny'], ['1', 'średni'], ['2', 'zgrubny']], (v) => set({ fit: Number(v) as HoleState['fit'] }, 'fit')) : []),
      ...number('d', s.kind === 'tap' ? 'Wiertło Ø [mm]' : 'Średnica Ø [mm]'),
      h('label', { htmlFor: 'hole-through' }, 'Na wylot'), through,
      ...(s.kind === 'tap' ? number('length', 'Długość gwintu [mm]', { hint: 'cała' }) : []),
      ...(s.through ? [] : [...number('depth', 'Głębokość [mm]'), h('label', { htmlFor: 'hole-flat' }, 'Płaskie dno'), level]),
      ...choice('hole-head', 'Pogłębienie', s.head, [['', 'brak'], ['bore', 'walcowe pod łeb'], ['sink', 'stożkowe 90°']], (head) => set({ head }, 'head')),
      ...(s.head ? number('headD', 'Pogłębienie Ø [mm]') : []),
      ...(s.head === 'bore' ? number('headH', 'Głębokość łba [mm]') : []),
    );
    if (active?.startsWith('hole-')) document.getElementById(active)?.focus();
    preview();
  }

  function apply(): void {
    const spec = specOf(s);
    if ('wrong' in spec) { info.textContent = spec.wrong; info.classList.add('bad'); document.getElementById(`hole-${spec.at}`)?.focus(); return; }
    if (!now) last = s;
    box.close();
    done(spec, every.checked);
  }

  box.replaceChildren(
    h('h2', { id: 'hole-title', tabIndex: -1 }, now ? `Zmień otwór ${now.text}` : 'Otwór'),
    h('div', { class: 'body' }, kinds, h('div', { class: 'split' }, form, h('div', {}, view, info))),
    h('div', { class: 'foot' }, ...(now && now.count > 1 ? [h('label', { class: 'all' }, every, `Zmień wszystkie jednakowe (${now.count})`)] : []), h('span', { class: 'gap' }), h('button', { type: 'button', class: 'btn', onclick: () => box.close() }, 'Anuluj'), h('button', { type: 'button', class: 'btn main', onclick: apply }, now ? 'Zapisz' : 'Wskaż miejsca')));
  render();
  box.showModal();
  (document.getElementById(s.kind === 'plain' ? 'hole-d' : 'hole-size') as HTMLElement | null)?.focus();
}
