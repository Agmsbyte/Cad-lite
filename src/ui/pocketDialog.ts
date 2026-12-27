import type { PocketPlan } from '../commands/pockets';
import { describeHole } from '../document/features';
import { KEYS, KEY_LENGTHS, hubLap } from '../document/keys';
import { asFeature, pocketOutline, ribSpec, spanOf } from '../document/pocket';
import type { HoleSpec } from '../kernel/protocol';
import { $, h } from './dom';

type Kind = 'key' | 'slot' | 'rect' | 'hub' | 'shape';
/** size to szerokość wpustu z tabeli; pusta = dobierz do średnicy. */
export interface PocketState { kind: Kind; size: string; d: string; length: string; r: string; depth: string; through: boolean; /** Nadlew zamiast kieszeni; głębokość to wtedy wysokość. */ boss?: true;
  /** Żebro: d to grubość, depth wysokość na początku, a rise na końcu. */ rib?: true; rise?: string;
  /** Pochylenie ścian w stopniach; puste = proste. */ draft?: string }
export const START: PocketState = { kind: 'key', size: '', d: '8', length: '40', r: '4', depth: '5', through: false };

const text = (n: number): string => String(Number(n.toFixed(3))).replace('.', ',');
const value = (s: string): number => (s.trim() === '' ? NaN : Number(s.trim().replace(',', '.')));
type Field = 'd' | 'length' | 'r' | 'depth' | 'rise' | 'draft';
interface Wrong { readonly wrong: string; readonly at: Field }

/** Ostatnio ustawiona kieszeń; następne otwarcie okna zaczyna od niej. */
let last = START;
let lastBoss: PocketState = { ...START, kind: 'shape', depth: '10', boss: true };
let lastRib: PocketState = { ...START, d: '6', depth: '20', rise: '0', rib: true };


/** Pochylenie z okna w radianach, 0 = proste ściany. */
function tiltOf(s: PocketState): number | Wrong {
  if (!s.draft?.trim()) return 0;
  const a = value(s.draft);
  return a >= 0 && a <= 60 ? (a * Math.PI) / 180 : { wrong: 'Pochylenie ścian może mieć od 0 do 60°', at: 'draft' };
}

/** Wymiary z okna albo powód, dla którego nic z nich nie będzie. */
export function planOf(s: PocketState): PocketPlan | Wrong {
  const [d, length, depth, r] = [value(s.d), value(s.length), value(s.depth), s.r.trim() === '' ? 0 : value(s.r)];
  const auto = (s.kind === 'key' || s.kind === 'hub') && !s.size;
  const tilt = tiltOf(s);
  if (typeof tilt !== 'number') return tilt;
  const draft = tilt > 0 ? { draft: tilt } : {};
  if (s.rib) {
    const end = value(s.rise ?? '');
    if (!(d > 0)) return { wrong: 'Podaj grubość większą od zera', at: 'd' };
    if (!(depth >= 0)) return { wrong: 'Podaj wysokość na początku żebra', at: 'depth' };
    if (!(end >= 0)) return { wrong: 'Podaj wysokość na końcu żebra', at: 'rise' };
    return depth > 0 || end > 0 ? { kind: 'rib', d, h: [depth, end], ...draft } : { wrong: 'Żebro musi mieć wysokość chociaż na jednym końcu', at: 'depth' };
  }
  if (s.kind === 'shape' && s.boss) return depth > 0 ? { kind: 'shape', depth, boss: true, ...draft } : { wrong: 'Podaj wysokość większą od zera', at: 'depth' };
  if (s.kind === 'shape') return s.through ? { kind: 'shape', depth: null } : depth > 0 ? { kind: 'shape', depth, ...draft } : { wrong: 'Podaj głębokość większą od zera', at: 'depth' };
  if (s.kind !== 'hub' && !(length > 0)) return { wrong: 'Podaj długość większą od zera', at: 'length' };
  if (s.kind === 'key' && auto) return { kind: 'key', b: null, t: null, length };
  if (s.kind === 'hub' && auto) return { kind: 'hub', b: null, t: null };
  if (!(d > 0)) return { wrong: 'Podaj szerokość większą od zera', at: 'd' };
  if ((s.kind === 'key' || s.kind === 'hub' || !s.through) && !(depth > 0)) return { wrong: 'Podaj głębokość większą od zera', at: 'depth' };
  if (s.kind === 'hub') return { kind: 'hub', b: d, t: depth };
  if (s.kind !== 'rect' && length < d) return { wrong: 'Rowek musi być dłuższy niż szerszy', at: 'length' };
  if (s.kind === 'key') return { kind: 'key', b: d, t: depth, length };
  if (s.kind === 'rect' && !(r >= 0 && r <= Math.min(d, length) / 2)) return { wrong: `Promień naroża może mieć najwyżej ${text(Math.min(d, length) / 2)} mm`, at: 'r' };
  return { kind: 'free', spec: { d, depth: s.through ? null : depth, slot: { length, r: s.kind === 'slot' ? d / 2 : r, ...(!s.through && draft) } } };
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
  const { length, r, use, bore, loops, rib, draft } = s.slot!;
  const tilt = draft ? { draft: text((draft * 180) / Math.PI) } : {};
  if (rib) return { ...START, rib: true, d: text(s.d), length: text(length), depth: text(rib.h[0]), rise: text(rib.h[1]), ...tilt };
  const kind: Kind = loops ? 'shape' : use ?? (Math.abs(r - s.d / 2) < s.d * 1e-6 ? 'slot' : 'rect');
  return { kind, size: use ? '*' : '', d: text(s.d), length: text(length), r: text(r), depth: use === 'hub' ? text(length - hubLap(bore!, s.d)) : s.depth === null ? '5' : text(s.depth), through: use !== 'hub' && s.depth === null, ...tilt, ...(s.boss && { boss: true as const }) };
}

/** Nowe wymiary gotowej kieszeni; to, do czego służy, się nie zmienia. */
export function specFrom(s: PocketState, was: HoleSpec): HoleSpec | Wrong {
  const plan = planOf(s);
  if ('wrong' in plan) return plan;
  if (plan.kind === 'free') return plan.spec;
  if (plan.kind === 'rib') return ribSpec(was.slot!.length, plan.d, plan.h, plan.draft);
  if (plan.kind === 'shape') { const { draft: _, ...slot } = was.slot!; return { ...was, depth: plan.depth, slot: { ...slot, ...(plan.draft && { draft: plan.draft }) } }; }
  if (plan.kind === 'key') return { d: plan.b!, depth: plan.t!, slot: { length: plan.length, r: plan.b! / 2, use: 'key' } };
  const bore = was.slot!.bore!;
  if (plan.b! >= bore * 2 || plan.t! <= hubLap(bore, plan.b!) * 0.5) return { wrong: 'Ten rowek jest za szeroki albo za płytki do tego otworu', at: 'd' };
  return { d: plan.b!, depth: null, slot: { length: plan.t! + hubLap(bore, plan.b!), r: 0, use: 'hub', bore } };
}

/** Przykład w oknie: dowolny obrys z wyspą. */
const SAMPLE: HoleSpec = { d: 26, depth: 5, slot: { length: 44, r: 0, loops: [{ closed: true, pts: [{ x: -20, y: -13 }, { x: 14, y: -13, bulge: 0.55 }, { x: 14, y: 5 }, { x: 0, y: 5 }, { x: 0, y: 13 }, { x: -20, y: 13 }] }, { closed: true, pts: [{ x: -15, y: 3, bulge: 1 }, { x: -6, y: 3, bulge: 1 }] }] } };

const NS = 'http://www.w3.org/2000/svg';
/** Rysunek: rowek pod wpust i w piaście w przekroju wałka, pozostałe z góry. */
function drawing(s: PocketState, own?: HoleSpec): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const n = (x: number) => x.toFixed(3);
  const path = (d: string, cls: string) => { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); p.setAttribute('class', cls); svg.append(p); };
  const view = (w: number, ht: number) => svg.setAttribute('viewBox', `${n(-w / 2)} ${n(-ht / 2)} ${n(w)} ${n(ht)}`);
  if (s.rib) {
    // Żebro z boku: podstawa, a nad nią grzbiet między wysokościami na obu końcach.
    const [a, b] = [Math.max(0, value(s.depth) || 0), Math.max(0, value(s.rise ?? '') || 0)];
    const l = own ? own.slot!.length : Math.max(a, b, 1) * 1.6;
    const k = Math.max(l, a, b);
    path(`M${n(0)} 0V${n(-a)}L${n(l)} ${n(-b)}V0Z`, 'solid'); path(`M${n(0)} 0V${n(-a)}L${n(l)} ${n(-b)}V0`, 'edge');
    path(`M${n(-k * 0.18)} 0H${n(l + k * 0.18)}`, 'edge');
    svg.setAttribute('viewBox', [-k * 0.22, -Math.max(a, b) - k * 0.1, l + k * 0.44, Math.max(a, b) + k * 0.2].map(n).join(' '));
    return svg;
  }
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
  const spec: HoleSpec = s.kind === 'shape' ? own ?? SAMPLE : 'wrong' in plan || plan.kind !== 'free' ? { d: 8, depth: 5, slot: { length: 30, r: 4 } } : plan.spec;
  const f = asFeature(spec);
  const [w, d] = [spec.slot!.length, spec.d];
  // Kieszeń ma szerokość liczoną w dół rysunku, tak jak SVG, więc obrys wychodzi tak, jak widać go z góry.
  const [[x0, x1], [y0, y1]] = [spanOf(f, 1, 0), spanOf(f, 0, 1)];
  path(pocketOutline(f).map((c) => {
    if (c.t === 'seg') return `M${n(c.a.x)} ${n(c.a.y)}L${n(c.b.x)} ${n(c.b.y)}`;
    const [p, q] = [c.a0, c.a0 + c.sweep].map((a) => `${n(c.c.x + c.r * Math.cos(a))} ${n(c.c.y + c.r * Math.sin(a))}`);
    return `M${p}A${n(c.r)} ${n(c.r)} 0 ${Math.abs(c.sweep) > Math.PI + 1e-9 ? 1 : 0} ${c.sweep > 0 ? 1 : 0} ${q}`;
  }).join(''), 'edge');
  const over = Math.max(w, d) * 0.06;
  if (s.kind === 'shape') { svg.setAttribute('viewBox', [x0 - over * 2, y0 - over * 2, x1 - x0 + over * 4, y1 - y0 + over * 4].map(n).join(' ')); return svg; }
  path(`M${n(-w / 2 - over)} 0H${n(w / 2 + over)}M0 ${n(-d / 2 - over)}V${n(d / 2 + over)}`, 'axis');
  view(w * 1.3 + over, d * 1.5 + over);
  return svg;
}

/** Okno z wymiarami kieszeni; done dostaje je w milimetrach. now to kieszeń, która się zmienia; all mówi, czy zmienić też takie same. */
export function openPocket(done: (plan: PocketPlan | HoleSpec, all: boolean) => void, now?: { spec: HoleSpec; text: string; count: number }, picked = false, mode: 'pocket' | 'boss' | 'rib' = now?.spec.slot?.rib ? 'rib' : now?.spec.boss ? 'boss' : 'pocket'): void {
  const [boss, rib] = [mode === 'boss', mode === 'rib'];
  const box = $<HTMLDialogElement>('pocket');
  // Zaznaczony obrys mówi już, czego ktoś chce.
  let s = now ? stateOf(now.spec) : rib ? lastRib : boss ? lastBoss : picked ? toKind(last, 'shape') : last;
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
    view.replaceChildren(drawing(s, now?.spec));
    view.classList.toggle('off', 'wrong' in got);
    if ('wrong' in got) { info.textContent = got.wrong; return; }
    if ('kind' in got && got.kind === 'rib') info.textContent = 'Wskaż początek i koniec żebra albo zaznacz przedtem narysowane linie. Początek może leżeć w środku nadlewu: żebro samo dojdzie do jego ściany.';
    else if ('kind' in got && got.kind === 'shape' && now) info.textContent = `Na rysunku: ${describeHole(asFeature({ ...now.spec, depth: got.depth }), 1, ',')}`;
    else if ('kind' in got && got.kind === 'shape' && boss) info.textContent = picked ? 'Nadlew wyrośnie z zaznaczonego obrysu, dokładnie tam, gdzie jest narysowany.' : 'Wskaż narysowany zamknięty obrys. Nadlew wyrośnie dokładnie nad nim, a obrys w środku zostanie odkryty.';
    else if ('kind' in got && got.kind === 'shape') info.textContent = picked ? 'Kieszeń powstanie z zaznaczonego obrysu, dokładnie tam, gdzie jest narysowany.' : 'Wskaż narysowany zamknięty obrys. Kieszeń powstanie dokładnie pod nim, a obrys w środku zostanie wyspą.';
    else if ('kind' in got && got.kind === 'key') info.textContent = got.b === null ? 'Kliknij wałek z boku. Szerokość i głębokość dobiorą się do jego średnicy, a rowek stanie na osi.' : `Na rysunku: ${describeHole(asFeature({ d: got.b, depth: got.t, slot: { length: got.length, r: got.b / 2, use: 'key' } }), 1, ',')}`;
    else if ('kind' in got && got.kind === 'hub') info.textContent = got.b === null ? 'Kliknij otwór piasty widziany od czoła. Rowek dobierze się do jego średnicy i przejdzie przez całą piastę.' : `Rowek ${text(got.b)} mm szeroki, ${text(got.t!)} mm w głąb ściany otworu`;
    else info.textContent = `Na rysunku: ${describeHole(asFeature('kind' in got ? (got as Extract<PocketPlan, { kind: 'free' }>).spec : got), 1, ',')}`;
  }
  const number = (key: Field, label: string, opt: { list?: readonly number[]; hint?: string } = {}) => [h('label', { htmlFor: `pocket-${key}` }, label), h('input', {
    id: `pocket-${key}`, value: s[key] ?? '', inputMode: 'decimal', autocomplete: 'off', placeholder: opt.hint ?? '', ...(opt.list && { list: 'pocket-lengths' }),
    oninput: (e: Event) => { s = { ...s, [key]: (e.target as HTMLInputElement).value }; preview(); },
    onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); apply(); } },
  })];
  const pickSize = (size: string) => set(sized(s, size));

  const main = h('button', { type: 'button', class: 'btn main', onclick: () => apply() });
  function render(): void {
    main.textContent = now ? 'Zmień' : rib ? (picked ? 'Dodaj żebra' : 'Wskaż miejsce') : s.kind === 'shape' ? (picked ? (boss ? 'Dodaj nadlew' : 'Frezuj') : 'Wskaż obrys') : 'Wskaż miejsce';
    const active = document.activeElement?.id;
    kinds.replaceChildren(...([['key', 'Pod wpust'], ['slot', 'Rowek'], ['rect', 'Kieszeń'], ['hub', 'W piaście'], ['shape', 'Z obrysu']] as const).map(([k, label]) => h('button', {
      type: 'button', role: 'radio', 'aria-checked': String(s.kind === k), 'data-kind': k,
      onclick: () => { set(toKind(s, k)); kinds.querySelector<HTMLElement>(`[data-kind=${k}]`)?.focus(); },
    }, label)));
    kinds.hidden = !!now || boss || rib;
    if (rib) {
      form.replaceChildren(...number('d', 'Grubość [mm]'), ...number('depth', 'Wysokość na początku [mm]'), ...number('rise', 'Wysokość na końcu [mm]'), ...number('draft', 'Pochylenie ścian [°]', { hint: '0' }));
      if (active?.startsWith('pocket-')) document.getElementById(active)?.focus();
      preview();
      return;
    }
    const key = s.kind === 'key' || s.kind === 'hub';
    const auto = key && !s.size;
    const through = h('input', { id: 'pocket-through', type: 'checkbox', checked: s.through, onchange: () => set({ through: through.checked }) });
    form.replaceChildren(
      ...(key && !now ? [h('label', { htmlFor: 'pocket-size' }, 'Wpust'), h('select', { id: 'pocket-size', onchange: (e: Event) => pickSize((e.target as HTMLSelectElement).value) },
        h('option', { value: '', selected: !s.size }, s.kind === 'hub' ? 'Dobierz do otworu' : 'Dobierz do wałka'), ...KEYS.map((k) => h('option', { value: String(k.b), selected: s.size === String(k.b) }, `${k.b}×${k.h} (Ø${k.over}–${k.to})`)))] : []),
      ...(s.kind === 'hub' || s.kind === 'shape' ? [] : number('length', 'Długość [mm]', s.kind === 'key' ? { list: KEY_LENGTHS } : {})),
      ...(auto || s.kind === 'shape' ? [] : number('d', 'Szerokość [mm]')),
      ...(s.kind === 'rect' ? number('r', 'Promień naroży [mm]', { hint: '0' }) : []),
      ...(key || boss ? [] : [h('label', { htmlFor: 'pocket-through' }, 'Na wylot'), through]),
      ...(auto || (!key && !boss && s.through) ? [] : number('depth', boss ? 'Wysokość [mm]' : s.kind === 'hub' ? 'W głąb ściany [mm]' : 'Głębokość [mm]')),
      ...(!key && (boss || !s.through) ? number('draft', 'Pochylenie ścian [°]', { hint: '0' }) : []),
      ...(now && s.kind === 'shape' ? [h('div', { class: 'buttons wide' }, h('button', { type: 'button', class: 'btn', onclick: () => { const plan = planOf(s); if ('wrong' in plan) { apply(); return; } box.close(); done(plan, false); } }, 'Wskaż nowy obrys'))] : []),
      h('datalist', { id: 'pocket-lengths' }, ...KEY_LENGTHS.map((l) => h('option', { value: String(l) }))),
    );
    if (active?.startsWith('pocket-')) document.getElementById(active)?.focus();
    preview();
  }

  function apply(): void {
    const got = result();
    if ('wrong' in got) { info.textContent = got.wrong; info.classList.add('bad'); document.getElementById(`pocket-${got.at}`)?.focus(); return; }
    if (!now) { if (rib) lastRib = s; else if (boss) lastBoss = s; else last = s; }
    box.close();
    done(got, every.checked);
  }

  box.replaceChildren(
    h('h2', { id: 'pocket-title', tabIndex: -1 }, now ? `Zmień: ${now.text}` : rib ? 'Żebro' : boss ? 'Nadlew' : 'Kieszeń albo rowek'),
    h('div', { class: 'body' }, kinds, h('div', { class: 'split' }, form, h('div', {}, view, info))),
    h('div', { class: 'foot' }, ...(now && now.count > 1 ? [h('label', { class: 'all' }, every, `Zmień wszystkie jednakowe (${now.count})`)] : []), h('span', { class: 'gap' }), h('button', { type: 'button', class: 'btn', onclick: () => box.close() }, 'Anuluj'), main),
  );
  render();
  box.showModal();
  (document.getElementById(rib ? 'pocket-d' : s.kind === 'hub' ? 'pocket-size' : s.kind === 'shape' ? 'pocket-depth' : 'pocket-length') as HTMLElement | null)?.focus();
}
