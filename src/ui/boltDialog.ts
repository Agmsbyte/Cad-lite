import type { BoltPlan } from '../commands/bolts';
import { SCREWS } from '../document/screws';
import { $, h } from './dom';

const POSTS: Readonly<Record<string, number>> = { M3: 7, M4: 9, M5: 11, M6: 13 };
/** Pola okna, tak jak je wpisano. count jest puste, gdy śruby stają w narożach. */
export interface BoltState { size: string; head: BoltPlan['head']; post: string; count: string | null }
type Wrong = { wrong: string; at: 'post' | 'count' };
let last: BoltState = { size: 'M3', head: 'sink', post: '7', count: null };

const value = (s: string): number => (s.trim() ? Number(s.trim().replace(',', '.')) : NaN);
const text = (n: number): string => String(Number(n.toFixed(2))).replace('.', ',');
export const boltStart = (round: boolean): BoltState => ({ ...last, count: round ? last.count ?? '4' : null });
/** Wymiary skręcenia albo to, co trzeba poprawić. */
export function boltFrom(s: BoltState): BoltPlan | Wrong {
  const post = value(s.post);
  const screw = SCREWS.find((x) => x.name === s.size)!;
  if (!(post >= screw.d * 1.5)) return { wrong: `Słupek pod ${s.size} musi mieć co najmniej ${text(screw.d * 1.5)} mm średnicy`, at: 'post' };
  const count = s.count === null ? null : value(s.count);
  if (count !== null && !(Number.isInteger(count) && count >= 2 && count <= 24)) return { wrong: 'Podaj liczbę śrub od 2 do 24', at: 'count' };
  return { size: s.size, head: s.head, post, count };
}

const NS = 'http://www.w3.org/2000/svg';
/** Przekrój przez jedną śrubę: płyta pokrywy z otworem, a pod nią słupek z gwintem. */
function drawing(s: BoltState): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  const n = (x: number) => String(Math.round(x * 1000) / 1000);
  const screw = SCREWS.find((x) => x.name === s.size)!;
  const post = Math.max(value(s.post) || 0, screw.d * 1.2) / 2;
  const clear = screw.clear[1] / 2;
  const [top, deep] = s.head === 'bore' ? [screw.bore![0] / 2, screw.bore![1]] : s.head === 'sink' ? [screw.sink! / 2, (screw.sink! - screw.clear[1]) / 2] : [clear, 0];
  const plate = Math.max(deep + screw.d * 0.5, screw.d);
  const [drill, thread, bottom] = [screw.drill / 2, screw.d * 2.5, screw.d * 2.5 + screw.pitch * 5];
  const tip = drill / Math.sqrt(3);
  const wide = Math.max(post, top) + screw.d * 1.2;
  const low = bottom + tip + screw.d * 0.6;
  const add = (d: string, cls: string) => { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); p.setAttribute('class', cls); svg.append(p); };
  const g = (low + plate) / 14;
  const hatch = (id: string, turn: number) => `<pattern id="${id}" width="${n(g)}" height="${n(g)}" patternUnits="userSpaceOnUse" patternTransform="rotate(${turn})"><path d="M${n(g / 2)} 0V${n(g)}" style="stroke:currentColor;stroke-width:1px"/></pattern>`;
  svg.innerHTML = `<defs>${hatch('bolt-hatch', 45)}${hatch('bolt-hatch-2', -45)}</defs>`;
  for (const k of [-1, 1]) {
    const x = (r: number) => n(k * r);
    const side = s.head === 'bore' ? `L${x(top)} ${n(-plate)}V${n(-plate + deep)}H${x(clear)}` : `L${x(top)} ${n(-plate)}L${x(clear)} ${n(-plate + deep)}`;
    const half = `M${x(wide)} ${n(-plate)}${side}V0H${x(wide)}z`;
    add(half, 'solid'); add(half, 'edge');
    // Słupek jest jedną częścią, więc jego połówki spotykają się pod czubkiem otworu.
    add(`M${x(post)} 0H${x(drill)}V${n(bottom)}L0 ${n(bottom + tip)}V${n(low)}H${x(post)}z`, 'solid other');
    add(`M${x(post)} ${n(low)}V0H${x(drill)}V${n(bottom)}L0 ${n(bottom + tip)}M${x(drill)} ${n(bottom)}H0M${x(clear)} 0H0M${x(top)} ${n(-plate)}H0${deep ? `M${x(clear)} ${n(-plate + deep)}H0` : ''}`, 'edge');
    add(`M${x(screw.d / 2)} 0V${n(thread)}`, 'thin'); add(`M${x(screw.d / 2)} ${n(thread)}H0`, 'edge');
  }
  add(`M0 ${n(-plate - screw.d * 0.5)}V${n(low)}`, 'axis');
  const m = wide * 0.06;
  svg.setAttribute('viewBox', [-wide - m, -plate - screw.d * 0.6, 2 * (wide + m), low + plate + screw.d * 0.7].map(n).join(' '));
  return svg;
}

/** Okno skręcania. round mówi, że otwarcie nie ma naroży i trzeba podać liczbę śrub; ready, że wiadomo już, które bryły skręcić; now to śruby gotowej pokrywy, które się zmienia. */
export function openBolt(done: (plan: BoltPlan | 'none') => void, { round, ready, now = null }: { round: boolean; ready: boolean; now?: BoltPlan | null }): void {
  const box = $<HTMLDialogElement>('bolt');
  let s: BoltState = now ? { size: now.size, head: now.head, post: text(now.post), count: now.count === null ? (round ? '4' : null) : String(now.count) } : boltStart(round);
  const view = h('div', { class: 'preview' });
  const info = h('p', { id: 'bolt-info', role: 'status' });
  const heads = h('div', { class: 'kinds', role: 'radiogroup', 'aria-label': 'Łeb śruby' });
  const form = h('div', { class: 'fields' });
  const show = () => {
    const got = boltFrom(s);
    info.classList.remove('bad');
    view.replaceChildren(drawing(s));
    view.classList.toggle('off', 'wrong' in got);
    const screw = SCREWS.find((x) => x.name === s.size)!;
    info.textContent = 'wrong' in got ? got.wrong : `${got.count ? `${got.count} słupki po obwodzie` : 'Słupki w narożach'} z gwintem ${s.size}, w pokrywie otwory Ø${text(screw.clear[1])}.${ready ? '' : ' Zaznacz potem skorupę i pokrywę.'}`;
    if (!('wrong' in got) && got.count && got.count > 4) info.textContent = info.textContent!.replace('słupki', 'słupków');
  };
  const apply = () => {
    const got = boltFrom(s);
    if ('wrong' in got) { info.textContent = got.wrong; info.classList.add('bad'); document.getElementById(`bolt-${got.at}`)?.focus(); return; }
    if (!now) last = { ...s, count: s.count ?? last.count };
    box.close();
    done(got);
  };
  const field = (key: 'post' | 'count', label: string) => [h('label', { htmlFor: `bolt-${key}` }, label), h('input', {
    id: `bolt-${key}`, value: s[key] ?? '', inputMode: 'decimal', autocomplete: 'off',
    oninput: (e: Event) => { s = { ...s, [key]: (e.target as HTMLInputElement).value }; show(); },
    onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); apply(); } },
  })];
  const render = () => {
    const active = document.activeElement?.id;
    heads.replaceChildren(...([['sink', 'Łeb stożkowy'], ['bore', 'Łeb walcowy'], ['', 'Łeb na wierzchu']] as const).map(([k, label]) => h('button', {
      type: 'button', role: 'radio', 'aria-checked': String(s.head === k), 'data-kind': k || 'top',
      onclick: () => { s = { ...s, head: k }; render(); heads.querySelector<HTMLElement>(`[data-kind=${k || 'top'}]`)?.focus(); },
    }, label)));
    form.replaceChildren(
      h('label', { htmlFor: 'bolt-size' }, 'Śruba'), h('select', { id: 'bolt-size', onchange: (e: Event) => { const size = (e.target as HTMLSelectElement).value; s = { ...s, size, post: String(POSTS[size]) }; render(); } },
        ...Object.keys(POSTS).map((x) => h('option', { value: x, selected: x === s.size }, x))),
      ...field('post', 'Średnica słupka [mm]'), ...(s.count === null ? [] : field('count', 'Liczba śrub')),
    );
    if (active?.startsWith('bolt-')) document.getElementById(active)?.focus();
    show();
  };
  box.replaceChildren(
    h('h2', { id: 'bolt-title', tabIndex: -1 }, now ? 'Zmień śruby pokrywy' : 'Skręcanie pokrywy'),
    h('div', { class: 'body' }, heads, h('div', { class: 'split' }, form, h('div', {}, view, info))),
    h('div', { class: 'foot' }, ...(now ? [h('button', { type: 'button', class: 'btn', onclick: () => { box.close(); done('none'); } }, 'Usuń śruby')] : []), h('span', { class: 'gap' }), h('button', { type: 'button', class: 'btn', onclick: () => box.close() }, 'Anuluj'), h('button', { type: 'button', class: 'btn main', onclick: apply }, now ? 'Zmień' : ready ? 'Skręć' : 'Wskaż bryły')),
  );
  render();
  box.showModal();
  document.getElementById('bolt-size')?.focus();
}
