import type { LidPlan } from '../commands/lid';
import { $, h } from './dom';

/** Pola okna, tak jak je wpisano. */
export interface LidState { plate: string; height: string; width: string; gap: string }
type Wrong = { wrong: string; at: keyof LidState };
export const LID: LidState = { plate: '3', height: '5', width: '2', gap: '0,2' };
let last = LID;

const value = (s: string): number => (s.trim() ? Number(s.trim().replace(',', '.')) : NaN);
/** Wymiary pokrywy albo to, co trzeba poprawić. */
export function lidFrom(s: LidState): LidPlan | Wrong {
  const [plate, height, width, gap] = [s.plate, s.height, s.width, s.gap].map(value) as [number, number, number, number];
  if (!(plate > 0)) return { wrong: 'Podaj grubość płyty większą od zera', at: 'plate' };
  if (!(height >= 0)) return { wrong: 'Podaj wysokość rantu; 0 to pokrywa bez rantu', at: 'height' };
  if (height === 0) return { plate, height, width: 0, gap: 0 };
  if (!(width > 0)) return { wrong: 'Podaj grubość rantu większą od zera', at: 'width' };
  if (!(gap >= 0)) return { wrong: 'Podaj luz na stronę, zero albo więcej', at: 'gap' };
  return { plate, height, width, gap };
}

const NS = 'http://www.w3.org/2000/svg';
/** Przekrój pokrywy stojącej na ściankach skorupy. */
function drawing(s: LidState): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  const n = (x: number) => String(Math.round(x * 1000) / 1000);
  const safe = (x: string, min: number) => Math.max(min, value(x) || 0);
  const [plate, height] = [safe(s.plate, 0.2), Math.max(0, value(s.height) || 0)];
  const [width, gap] = [safe(s.width, 0.2), Math.max(0, value(s.gap) || 0)];
  const wall = Math.max(plate, 1);
  const half = Math.max(wall + gap + width * 2.5 + height, plate * 5, 12);
  const deep = Math.max(height * 1.6, plate * 2.5, 6);
  const add = (d: string, cls: string) => { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); p.setAttribute('class', cls); svg.append(p); };
  // Kreskowanie rośnie razem z rysunkiem, żeby zawsze wyglądało tak samo.
  const g = half / 10;
  svg.innerHTML = `<defs><pattern id="lid-hatch" width="${n(g)}" height="${n(g)}" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M${n(g / 2)} 0V${n(g)}" style="stroke:currentColor;stroke-width:1px"/></pattern></defs>`;
  const wide = half * 2;
  for (const x of [0, wide - wall]) add(`M${n(x)} 0h${n(wall)}v${n(deep)}h${n(-wall)}z`, 'thin');
  // Pokrywa jednym obrysem: płyta, a pod nią rant z obu stron.
  const [a, b] = [wall + gap, wall + gap + width];
  const lid = height > 0 ? `M0 ${n(-plate)}H${n(wide)}V0H${n(wide - a)}V${n(height)}H${n(wide - b)}V0H${n(b)}V${n(height)}H${n(a)}V0H0z` : `M0 ${n(-plate)}H${n(wide)}V0H0z`;
  add(lid, 'solid');
  add(lid, 'edge');
  svg.setAttribute('viewBox', [-half * 0.08, -plate - half * 0.08, half * 2.16, plate + deep + half * 0.16].map(n).join(' '));
  return svg;
}

const text = (n: number): string => String(Number(n.toFixed(4))).replace('.', ',');
/** Okno pokrywy. ready mówi, że wiadomo już, na czym ma stanąć; now to wymiary gotowej pokrywy, którą się zmienia. */
export function openLid(done: (plan: LidPlan) => void, ready: boolean, now: LidPlan | null = null): void {
  const box = $<HTMLDialogElement>('lid');
  let s: LidState = now ? { plate: text(now.plate), height: text(now.height), width: now.height > 0 ? text(now.width) : last.width, gap: now.height > 0 ? text(now.gap) : last.gap } : last;
  const view = h('div', { class: 'preview' });
  const info = h('p', { id: 'lid-info', role: 'status' });
  const show = () => {
    const got = lidFrom(s);
    info.classList.remove('bad');
    view.replaceChildren(drawing(s));
    view.classList.toggle('off', 'wrong' in got);
    info.textContent = 'wrong' in got ? got.wrong : now ? 'Rant dopasuje się do skorupy, a otwory i śruby zostaną. Zaokrąglenia płyty przetrwają, jeśli nie zmienisz jej grubości.' : ready ? 'Pokrywa stanie na otwarciu skorupy jako osobna bryła.' : 'Wskaż potem w widoku 3D płaski brzeg dookoła otwarcia.';
  };
  const apply = () => {
    const got = lidFrom(s);
    if ('wrong' in got) { info.textContent = got.wrong; info.classList.add('bad'); document.getElementById(`lid-${got.at}`)?.focus(); return; }
    if (!now) last = s;
    box.close();
    done(got);
  };
  const field = (key: keyof LidState, label: string, hint = '') => [h('label', { htmlFor: `lid-${key}` }, label), h('input', {
    id: `lid-${key}`, value: s[key], inputMode: 'decimal', autocomplete: 'off', placeholder: hint,
    oninput: (e: Event) => { s = { ...s, [key]: (e.target as HTMLInputElement).value }; show(); },
    onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); apply(); } },
  })];
  box.replaceChildren(
    h('h2', { id: 'lid-title', tabIndex: -1 }, now ? 'Zmień pokrywę' : 'Pokrywa'),
    h('div', { class: 'body' }, h('div', { class: 'split' },
      h('div', { class: 'fields' }, ...field('plate', 'Grubość płyty [mm]'), ...field('height', 'Wysokość rantu [mm]', '0'), ...field('width', 'Grubość rantu [mm]'), ...field('gap', 'Luz na stronę [mm]', '0')),
      h('div', {}, view, info))),
    h('div', { class: 'foot' }, h('span', { class: 'gap' }), h('button', { type: 'button', class: 'btn', onclick: () => box.close() }, 'Anuluj'), h('button', { type: 'button', class: 'btn main', onclick: apply }, now ? 'Zmień' : ready ? 'Dodaj pokrywę' : 'Wskaż brzeg')),
  );
  show();
  box.showModal();
  document.getElementById('lid-plate')?.focus();
}
