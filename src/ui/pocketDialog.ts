import type { PocketPlan } from '../commands/pockets';
import { describeHole } from '../document/features';
import { KEYS, KEY_LENGTHS, hubLap } from '../document/keys';
import { asFeature, pocketOutline } from '../document/pocket';
import type { HoleSpec } from '../kernel/protocol';
import { $, h } from './dom';

type Kind = 'key' | 'slot' | 'rect' | 'hub';
/** size to szerokość wpustu z tabeli; pusta = dobierz do średnicy. */
export interface PocketState { kind: Kind; size: string; d: string; length: string; r: string; depth: string; through: boolean }
export const START: PocketState = { kind: 'key', size: '', d: '8', length: '40', r: '4', depth: '5', through: false };

const text = (n: number): string => String(Number(n.toFixed(3))).replace('.', ',');
const value = (s: string): number => (s.trim() === '' ? NaN : Number(s.trim().replace(',', '.')));
type Field = 'd' | 'length' | 'r' | 'depth';
interface Wrong { readonly wrong: string; readonly at: Field }

/** Ostatnio ustawiona kieszeń; następne otwarcie okna zaczyna od niej. */
let last = START;

/** Wymiary z okna albo powód, dla którego nic z nich nie będzie. */
export function planOf(s: PocketState): PocketPlan | Wrong {
  const [d, length, depth, r] = [value(s.d), value(s.length), value(s.depth), s.r.trim() === '' ? 0 : value(s.r)];
  const auto = (s.kind === 'key' || s.kind === 'hub') && !s.size;
  if (s.kind !== 'hub' && !(length > 0)) return { wrong: 'Podaj długość większą od zera', at: 'length' };
  if (s.kind === 'key' && auto) return { kind: 'key', b: null, t: null, length };
  if (s.kind === 'hub' && auto) return { kind: 'hub', b: null, t: null };
  if (!(d > 0)) return { wrong: 'Podaj szerokość większą od zera', at: 'd' };
  if ((s.kind === 'key' || s.kind === 'hub' || !s.through) && !(depth > 0)) return { wrong: 'Podaj głębokość większą od zera', at: 'depth' };
  if (s.kind === 'hub') return { kind: 'hub', b: d, t: depth };
  if (s.kind !== 'rect' && length < d) return { wrong: 'Rowek musi być dłuższy niż szerszy', at: 'length' };
  if (s.kind === 'key') return { kind: 'key', b: d, t: depth, length };
  if (s.kind === 'rect' && !(r >= 0 && r <= Math.min(d, length) / 2)) return { wrong: `Promień naroża może mieć najwyżej ${text(Math.min(d, length) / 2)} mm`, at: 'r' };
  return { kind: 'free', spec: { d, depth: s.through ? null : depth, slot: { length, r: s.kind === 'slot' ? d / 2 : r } } };
}

/** Wymiary wpustu wybranego z tabeli; pusty rozmiar zostawia pola bez zmian. */
const sized = (s: PocketState, size: string): PocketState => { const k = KEYS.find((x) => String(x.b) === size); return { ...s, size, ...(k && { d: text(k.b), depth: text(s.kind === 'hub' ? k.t2 : k.t1) }) }; };
/** Zmiana rodzaju. Kieszeń z promieniem na całą szerokość byłaby rowkiem, więc dostaje mniejszy. */
export function toKind(s: PocketState, kind: Kind): PocketState {
  const next = { ...s, kind };
  if (kind === 'key' || kind === 'hub') return sized(next, s.size);
  const half = Math.min(value(s.d), value(s.length)) / 2;
  return kind === 'rect' && value(s.r) >= half ? { ...next, r: text(half / 2) } : next;
}

/** Pola okna dla gotowej kieszeni, w milimetrach. */
export function stateOf(s: HoleSpec): PocketState {
  const { length, r, use, bore } = s.slot!;
  const kind: Kind = use ?? (Math.abs(r - s.d / 2) < s.d * 1e-6 ? 'slot' : 'rect');
  return { kind, size: use ? '*' : '', d: text(s.d), length: text(length), r: text(r), depth: use === 'hub' ? text(length - hubLap(bore!, s.d)) : s.depth === null ? '5' : text(s.depth), through: use !== 'hub' && s.depth === null };
}

/** Nowe wymiary gotowej kieszeni; to, do czego służy, się nie zmienia. */
export function specFrom(s: PocketState, was: HoleSpec): HoleSpec | Wrong {
  const plan = planOf(s);
  if ('wrong' in plan) return plan;
  if (plan.kind === 'free') return plan.spec;
  if (plan.kind === 'key') return { d: plan.b!, depth: plan.t!, slot: { length: plan.length, r: plan.b! / 2, use: 'key' } };
  const bore = was.slot!.bore!;
  if (plan.b! >= bore * 2 || plan.t! <= hubLap(bore, plan.b!) * 0.5) return { wrong: 'Ten rowek jest za szeroki albo za płytki do tego otworu', at: 'd' };
  return { d: plan.b!, depth: null, slot: { length: plan.t! + hubLap(bore, plan.b!), r: 0, use: 'hub', bore } };
}

const NS = 'http://www.w3.org/2000/svg';
/** Rysunek: rowek pod wpust i w piaście w przekroju wałka, pozostałe z góry. */
function drawing(s: PocketState): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const n = (x: number) => x.toFixed(3);
  const path = (d: string, cls: string) => { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); p.setAttribute('class', cls); svg.append(p); };
  const view = (w: number, ht: number) => svg.setAttribute('viewBox', `${n(-w / 2)} ${n(-ht / 2)} ${n(w)} ${n(ht)}`);
  if (s.kind === 'key' || s.kind === 'hub') {
    const own = value(s.d);
    const key = KEYS.find((k) => String(k.b) === s.size) ?? KEYS.reduce((a, k) => (Math.abs(k.b - (s.size && own > 0 ? own : 8)) < Math.abs(a.b - (s.size && own > 0 ? own : 8)) ? k : a));
    const r = key.to / 2;
    const b = s.size && own > 0 ? Math.min(own, r * 1.8) : key.b;
    const t = s.size && value(s.depth) > 0 ? Math.min(value(s.depth), r * 1.2) : s.kind === 'key' ? key.t1 : key.t2;
    const y = Math.sqrt(r * r - (b * b) / 4);
    const gap = r / 7;
    svg.innerHTML = `<defs><pattern id="pocket-hatch" patternUnits="userSpaceOnUse" width="${n(gap)}" height="${n(gap)}" patternTransform="rotate(-45)"><path d="M0 0H${n(gap)}" class="thin"/></pattern></defs>`;
    if (s.kind === 'key') {
      const line = `M${n(-b / 2)} ${n(-y)}V${n(t - r)}H${n(b / 2)}V${n(-y)}A${n(r)} ${n(r)} 0 1 1 ${n(-b / 2)} ${n(-y)}Z`;
      path(line, 'solid'); path(line, 'edge');
      view(r * 2.7, r * 2.35);
    } else {
      const R = r * 1.75;
      const inner = `M${n(-b / 2)} ${n(-y)}V${n(-r - t)}H${n(b / 2)}V${n(-y)}A${n(r)} ${n(r)} 0 1 1 ${n(-b / 2)} ${n(-y)}Z`;
      const outer = `M${n(-R)} 0A${n(R)} ${n(R)} 0 1 1 ${n(R)} 0A${n(R)} ${n(R)} 0 1 1 ${n(-R)} 0Z`;
      path(outer + inner, 'solid'); path(outer + inner, 'edge');
      view(R * 2.5, R * 2.2);
    }
    const c = s.kind === 'key' ? r * 1.12 : r * 1.9;
    path(`M${n(-c)} 0H${n(c)}M0 ${n(-c)}V${n(c)}`, 'axis');
    return svg;
  }
  const plan = planOf(s);
  const spec: HoleSpec = 'wrong' in plan || plan.kind !== 'free' ? { d: 8, depth: 5, slot: { length: 30, r: 4 } } : plan.spec;
  const f = asFeature(spec);
  const [w, d] = [spec.slot!.length, spec.d];
  path(pocketOutline(f).map((c) => {
    if (c.t === 'seg') return `M${n(c.a.x)} ${n(c.a.y)}L${n(c.b.x)} ${n(c.b.y)}`;
    const [p, q] = [c.a0, c.a0 + c.sweep].map((a) => `${n(c.c.x + c.r * Math.cos(a))} ${n(c.c.y + c.r * Math.sin(a))}`);
    return `M${p}A${n(c.r)} ${n(c.r)} 0 0 1 ${q}`;
  }).join(''), 'edge');
  const over = Math.max(w, d) * 0.06;
  path(`M${n(-w / 2 - over)} 0H${n(w / 2 + over)}M0 ${n(-d / 2 - over)}V${n(d / 2 + over)}`, 'axis');
  view(w * 1.3 + over, d * 1.5 + over);
  return svg;
}

/** Okno z wymiarami kieszeni; done dostaje je w milimetrach. now to kieszeń, która się zmienia; all mówi, czy zmienić też takie same. */
export function openPocket(done: (plan: PocketPlan | HoleSpec, all: boolean) => void, now?: { spec: HoleSpec; text: string; count: number }): void {
  const box = $<HTMLDialogElement>('pocket');
  let s = now ? stateOf(now.spec) : last;
  const every = h('input', { id: 'pocket-all', type: 'checkbox', checked: true });
  const form = h('div', { class: 'fields' });
  const view = h('div', { class: 'preview' });
  const info = h('p', { id: 'pocket-info', role: 'status' });
  const kinds = h('div', { class: 'kinds four', role: 'radiogroup', 'aria-label': 'Rodzaj kieszeni' });
  const result = () => (now ? specFrom(s, now.spec) : planOf(s));
  const set = (patch: Partial<PocketState>) => { s = { ...s, ...patch }; render(); };

  function preview(): void {
    const got = result();
    info.classList.remove('bad');
    view.replaceChildren(drawing(s));
    view.classList.toggle('off', 'wrong' in got);
    if ('wrong' in got) { info.textContent = got.wrong; return; }
    if ('kind' in got && got.kind === 'key') info.textContent = got.b === null ? 'Kliknij wałek z boku. Szerokość i głębokość dobiorą się do jego średnicy, a rowek stanie na osi.' : `Na rysunku: ${describeHole(asFeature({ d: got.b, depth: got.t, slot: { length: got.length, r: got.b / 2, use: 'key' } }), 1, ',')}`;
    else if ('kind' in got && got.kind === 'hub') info.textContent = got.b === null ? 'Kliknij otwór piasty widziany od czoła. Rowek dobierze się do jego średnicy i przejdzie przez całą piastę.' : `Rowek ${text(got.b)} mm szeroki, ${text(got.t!)} mm w głąb ściany otworu`;
    else info.textContent = `Na rysunku: ${describeHole(asFeature('kind' in got ? got.spec : got), 1, ',')}`;
  }
  const number = (key: Field, label: string, opt: { list?: readonly number[]; hint?: string } = {}) => [h('label', { htmlFor: `pocket-${key}` }, label), h('input', {
    id: `pocket-${key}`, value: s[key], inputMode: 'decimal', autocomplete: 'off', placeholder: opt.hint ?? '', ...(opt.list && { list: 'pocket-lengths' }),
    oninput: (e: Event) => { s = { ...s, [key]: (e.target as HTMLInputElement).value }; preview(); },
    onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); apply(); } },
  })];
  const pickSize = (size: string) => set(sized(s, size));

  function render(): void {
    const active = document.activeElement?.id;
    kinds.replaceChildren(...([['key', 'Pod wpust'], ['slot', 'Rowek'], ['rect', 'Kieszeń'], ['hub', 'W piaście']] as const).map(([k, label]) => h('button', {
      type: 'button', role: 'radio', 'aria-checked': String(s.kind === k), 'data-kind': k,
      onclick: () => { set(toKind(s, k)); kinds.querySelector<HTMLElement>(`[data-kind=${k}]`)?.focus(); },
    }, label)));
    kinds.hidden = !!now;
    const key = s.kind === 'key' || s.kind === 'hub';
    const auto = key && !s.size;
    const through = h('input', { id: 'pocket-through', type: 'checkbox', checked: s.through, onchange: () => set({ through: through.checked }) });
    form.replaceChildren(
      ...(key && !now ? [h('label', { htmlFor: 'pocket-size' }, 'Wpust'), h('select', { id: 'pocket-size', onchange: (e: Event) => pickSize((e.target as HTMLSelectElement).value) },
        h('option', { value: '', selected: !s.size }, s.kind === 'hub' ? 'Dobierz do otworu' : 'Dobierz do wałka'), ...KEYS.map((k) => h('option', { value: String(k.b), selected: s.size === String(k.b) }, `${k.b}×${k.h} (Ø${k.over}–${k.to})`)))] : []),
      ...(s.kind === 'hub' ? [] : number('length', 'Długość [mm]', s.kind === 'key' ? { list: KEY_LENGTHS } : {})),
      ...(auto ? [] : number('d', 'Szerokość [mm]')),
      ...(s.kind === 'rect' ? number('r', 'Promień naroży [mm]', { hint: '0' }) : []),
      ...(key ? [] : [h('label', { htmlFor: 'pocket-through' }, 'Na wylot'), through]),
      ...(auto || (!key && s.through) ? [] : number('depth', s.kind === 'hub' ? 'W głąb ściany [mm]' : 'Głębokość [mm]')),
      h('datalist', { id: 'pocket-lengths' }, ...KEY_LENGTHS.map((l) => h('option', { value: String(l) }))),
    );
    if (active?.startsWith('pocket-')) document.getElementById(active)?.focus();
    preview();
  }

  function apply(): void {
    const got = result();
    if ('wrong' in got) { info.textContent = got.wrong; info.classList.add('bad'); document.getElementById(`pocket-${got.at}`)?.focus(); return; }
    if (!now) last = s;
    box.close();
    done(got, every.checked);
  }

  box.replaceChildren(
    h('h2', { id: 'pocket-title', tabIndex: -1 }, now ? `Zmień: ${now.text}` : 'Kieszeń albo rowek'),
    h('div', { class: 'body' }, kinds, h('div', { class: 'split' }, form, h('div', {}, view, info))),
    h('div', { class: 'foot' }, ...(now && now.count > 1 ? [h('label', { class: 'all' }, every, `Zmień wszystkie jednakowe (${now.count})`)] : []), h('span', { class: 'gap' }), h('button', { type: 'button', class: 'btn', onclick: () => box.close() }, 'Anuluj'), h('button', { type: 'button', class: 'btn main', onclick: apply }, now ? 'Zmień' : 'Wskaż miejsce')),
  );
  render();
  box.showModal();
  (document.getElementById(s.kind === 'hub' ? 'pocket-size' : 'pocket-length') as HTMLElement | null)?.focus();
}
