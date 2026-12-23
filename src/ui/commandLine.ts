import type { Vec } from '../geometry/vec';
import type { CommandManager } from '../interaction/command';
import { $, h } from './dom';

/** Linia komend: historia, pytanie, opcje jako przyciski i podpowiedzi nazw. */
export class CommandLine {
  private readonly input = $<HTMLInputElement>('command-input');
  private readonly list = $<HTMLUListElement>('suggest');
  private readonly log = $<HTMLOListElement>('history');
  private readonly typed: string[] = [];
  private recall = 0;
  private chosen = -1;

  constructor(private readonly cad: CommandManager, private readonly cursor: () => Vec, private readonly escape: () => void) {
    this.input.addEventListener('input', () => this.suggest());
    this.input.addEventListener('keydown', (e) => this.key(e));
    this.input.addEventListener('blur', () => setTimeout(() => { this.list.hidden = true; }, 150));
    $('enter').addEventListener('click', () => this.submit());
    $('escape').addEventListener('click', () => this.escape());
    this.update();
  }

  print(message: string): void {
    this.log.append(h('li', {}, message));
    while (this.log.childElementCount > 200) this.log.firstElementChild!.remove();
    this.log.scrollTop = this.log.scrollHeight;
  }

  /** Klawisz naciśnięty nad rysunkiem trafia tutaj, tak jak w innych programach CAD. */
  focus(): void { this.input.focus({ preventScroll: true }); }
  get empty(): boolean { return !this.input.value; }

  update(): void {
    const { ask, active } = this.cad;
    $('prompt').textContent = active && ask ? `${active.label}: ${ask.prompt}${ask.def ? ` <${ask.def}>` : ''}` : 'Komenda';
    $('keywords').replaceChildren(...(ask?.keywords ?? []).map((k) => h('button', {
      type: 'button', title: `Wpisz ${k.key}`,
      onclick: () => { this.input.value = ''; this.cad.answer({ t: 'key', key: k.key }); },
    }, ...label(k.key, k.label))));
    this.input.placeholder = !active ? 'np. L, C, TRIM' : ask?.kind === 'point' ? 'x,y lub @dx,dy' : '';
    this.input.inputMode = ask?.kind === 'number' ? 'decimal' : 'text';
    this.list.hidden = true;
  }

  submit(): void {
    const pick = !this.list.hidden && this.chosen >= 0 ? this.list.children[this.chosen] as HTMLElement : null;
    const text = pick?.dataset['name'] ?? this.input.value;
    this.input.value = '';
    this.list.hidden = true;
    if (text.trim()) {
      this.typed.push(text);
      this.print(`${$('prompt').textContent}: ${text}`);
    }
    this.recall = this.typed.length;
    this.cad.submit(text, this.cursor());
  }

  private key(e: KeyboardEvent): void {
    const text = this.cad.ask?.kind === 'text' && !this.cad.ask.keywords;
    if (e.key === 'Enter' || (e.key === ' ' && !text)) { e.preventDefault(); this.submit(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const d = e.key === 'ArrowDown' ? 1 : -1;
      if (!this.list.hidden) this.choose((this.chosen + d + this.list.childElementCount) % this.list.childElementCount);
      else {
        this.recall = Math.max(0, Math.min(this.typed.length, this.recall + d));
        this.input.value = this.typed[this.recall] ?? '';
      }
    }
    if (e.key === 'Tab' && !this.list.hidden && this.chosen >= 0) {
      e.preventDefault();
      this.input.value = (this.list.children[this.chosen] as HTMLElement).dataset['name']!;
      this.list.hidden = true;
    }
  }

  private suggest(): void {
    const v = this.input.value.trim();
    const found = this.cad.active ? (v.startsWith("'") ? this.cad.suggest(v).filter((c) => c.transparent) : []) : this.cad.suggest(v);
    this.list.replaceChildren(...found.map((c) => h('li', {
      role: 'option', 'data-name': (this.cad.active ? "'" : '') + c.name,
      onpointerdown: (e: Event) => { e.preventDefault(); this.input.value = (this.cad.active ? "'" : '') + c.name; this.list.hidden = true; this.submit(); },
    }, h('b', {}, c.aliases[0] ? `${c.name} (${c.aliases[0]})` : c.name), h('span', {}, c.label))));
    this.list.hidden = !found.length;
    this.choose(found.length ? 0 : -1);
  }

  private choose(i: number): void {
    this.chosen = i;
    [...this.list.children].forEach((li, k) => li.setAttribute('aria-selected', String(k === i)));
  }
}

/** Litera klawisza podkreślona w nazwie, a jeśli w niej nie występuje, dopisana przed nazwą. */
function label(key: string, name: string): (Node | string)[] {
  if (key.toUpperCase() === name.toUpperCase()) return [name];
  const i = name.toUpperCase().indexOf(key.toUpperCase());
  if (key.length > 1 || i < 0) return [h('b', {}, key), ` ${name}`];
  return [name.slice(0, i), h('b', {}, name[i]!), name.slice(i + 1)];
}
