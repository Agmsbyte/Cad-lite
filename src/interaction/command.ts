import { type Vec, DEG, add, angleOf, dist, norm, mul, polar, sub } from '../geometry/vec';
import type { Drawing, Transaction } from '../document/document';
import type { Draft, Entity, EntityId, SolidEnt } from '../document/types';
import type { Job, JobResult } from '../kernel/protocol';
import type { View } from './view';

/** Opcja w nawiasie kwadratowym: klawisz, który ją wybiera, i pełna nazwa. */
export interface Keyword { key: string; label: string }

interface AskBase { prompt: string; keywords?: readonly Keyword[]; def?: string; /** Podgląd widoczny przez całe pytanie, niezależnie od kursora. */ show?: readonly Draft[] }
/** Pytanie komendy do użytkownika. Komenda jest maszyną stanów: każde yield to jeden stan. */
export type Ask =
  | (AskBase & { kind: 'point'; base?: Vec | null; preview?: (p: Vec) => readonly Draft[]; noSnap?: boolean; box?: Vec; /** Gdy w pobliżu nie ma punktu, przyciąga do najbliższej linii. */ edge?: boolean })
  /** rise: liczba to wysokość; widok 3D pokazuje obrysy podniesione na nią i pozwala wskazać ją myszą nad punktem at. */
  | (AskBase & { kind: 'number'; base?: Vec | null; noSnap?: boolean; angle?: boolean; preview?: (n: number) => readonly Draft[]; positive?: boolean; rise?: { at: Vec; outline: readonly Draft[] } })
  | (AskBase & { kind: 'select' })
  | (AskBase & { kind: 'pick'; accept?: (e: Entity) => boolean; hint?: (e: Entity, p: Vec) => readonly Draft[] })
  | (AskBase & { kind: 'text' })
  /** Krawędzie brył w widoku 3D; chosen są już wybrane. Wpisana liczba zmienia wielkość. */
  | (AskBase & { kind: 'edge'; chosen: readonly EdgeRef[] })
  /** Ściany brył w widoku 3D; base to ściana, od której liczy się pochylenie. */
  | (AskBase & { kind: 'face'; chosen: readonly FaceRef[]; base: FaceRef | null })
  /** Komenda czeka na silnik 3D, a nie na użytkownika. */
  | (AskBase & { kind: 'wait'; task: Task });

/** Krawędź bryły: numer w shape.edges. */
export interface EdgeRef { readonly id: EntityId; readonly i: number }
/** Ściana bryły: numer z faces.ts. */
export interface FaceRef { readonly id: EntityId; readonly i: number }

/** Zadanie w toku. Po cancel() wynik już nikogo nie interesuje. */
export interface Task { readonly done: Promise<JobResult>; cancel(): void }

export type Answer =
  | { t: 'point'; p: Vec }
  | { t: 'number'; n: number }
  | { t: 'key'; key: string }
  | { t: 'text'; s: string }
  | { t: 'pick'; e: Entity; p: Vec }
  | { t: 'enter' }
  | { t: 'edge' | 'face'; e: SolidEnt; i: number }
  | { t: 'done'; result: JobResult }
  | { t: 'failed'; message: string };

export type Script = Generator<Ask, void, Answer>;

/** Wszystko, czego komenda może użyć. Interfejs podstawia prawdziwe okna, test – zaślepki. */
export interface CommandContext {
  readonly doc: Drawing;
  readonly view: View;
  /** Transakcja komendy; Esc ją wycofuje, chyba że komenda ma keepOnCancel. */
  readonly tx: Transaction;
  readonly selection: Selection;
  /** Ostatnio użyte wartości (promień zaokrąglenia, wysokość tekstu…). */
  readonly vars: Record<string, number | string>;
  print(message: string): void;
  redraw(): void;
  /** Akcje wykonywane przez interfejs: otwieranie plików, okna. */
  ui(action: string): void;
  /** Zleca pracę silnikowi 3D. */
  solve(job: Job): Task;
}

export interface CommandDef {
  name: string;
  label: string;
  aliases: readonly string[];
  run: (ctx: CommandContext) => Script;
  /** Komenda działa bez własnej transakcji (widok, pliki, cofanie). */
  bare?: boolean;
  /** Może działać w trakcie innej, po wpisaniu z apostrofem. */
  transparent?: boolean;
  /** Esc zatwierdza to, co już powstało (rysowanie ciągu odcinków). */
  keepOnCancel?: boolean;
}

export class Selection {
  private set = new Set<EntityId>();
  private listeners = new Set<() => void>();

  constructor(private readonly doc: Drawing) {
    doc.onChange((e) => {
      const gone = [...(e.ids ?? this.set)].filter((id) => this.set.has(id) && !doc.entities.has(id));
      if (gone.length) this.update(() => gone.forEach((id) => this.set.delete(id)));
    });
  }

  get ids(): ReadonlySet<EntityId> { return this.set; }
  get size(): number { return this.set.size; }
  get entities(): Entity[] { return [...this.set].map((id) => this.doc.entities.get(id)!).filter(Boolean); }

  onChange(fn: () => void): void { this.listeners.add(fn); }
  private update(fn: () => void): void { fn(); this.listeners.forEach((l) => l()); }

  replace(ids: Iterable<EntityId>): void { const next = new Set(ids); this.update(() => { this.set = next; }); }
  clear(): void { if (this.set.size) this.replace([]); }
  add(ids: Iterable<EntityId>): void { this.update(() => { for (const id of ids) this.set.add(id); }); }
  remove(ids: Iterable<EntityId>): void { this.update(() => { for (const id of ids) this.set.delete(id); }); }
}

interface Frame { def: CommandDef; script: Script; ask: Ask; tx: Transaction | null; ctx: CommandContext }

export interface Host {
  doc: Drawing; view: View; selection: Selection;
  print(message: string): void;
  redraw(): void;
  ui(action: string): void;
  solve?(job: Job): Task;
  /** Silnik 3D odmówił; komunikat jest już w historii. */
  failed?(message: string): void;
  /** Wywoływane przed startem komendy, zanim otworzy transakcję. */
  starting?(): void;
  /** Wywoływane po każdej zmianie stanu: nowe pytanie, koniec komendy. */
  changed(): void;
}

/** Uruchamia komendy i podaje im odpowiedzi. Nie wie nic o myszy ani o przeglądarce. */
export class CommandManager {
  private frames: Frame[] = [];
  private readonly byName = new Map<string, CommandDef>();
  private last: string | null = null;
  readonly vars: Record<string, number | string> = {};

  constructor(private readonly host: Host, readonly commands: readonly CommandDef[]) {
    for (const c of commands) for (const n of [c.name, ...c.aliases]) this.byName.set(n.toUpperCase(), c);
  }

  get active(): CommandDef | null { return this.top?.def ?? null; }
  get ask(): Ask | null { return this.top?.ask ?? null; }
  get repeatable(): string | null { return this.last; }
  private get top(): Frame | undefined { return this.frames[this.frames.length - 1]; }

  find(name: string): CommandDef | undefined { return this.byName.get(name.toUpperCase()); }

  /** Podpowiedzi do linii komend: najpierw zgodność skrótu, potem początek nazwy. */
  suggest(text: string, limit = 6): CommandDef[] {
    const q = text.toUpperCase().replace(/^'/, '');
    if (!q) return [];
    const exact = this.byName.get(q);
    const rest = this.commands.filter((c) => c !== exact && ([c.name, ...c.aliases].some((n) => n.toUpperCase().startsWith(q)) || c.label.toUpperCase().includes(q)));
    return [...(exact ? [exact] : []), ...rest].slice(0, limit);
  }

  run(name: string): boolean {
    const def = this.byName.get(name.toUpperCase().replace(/^'/, ''));
    if (!def) { this.host.print(`Nieznana komenda: ${name}`); return false; }
    if (this.top && !(def.transparent)) this.cancel();
    if (!this.top) this.host.starting?.();
    const tx = def.bare ? null : this.host.doc.begin(def.label);
    const { doc, view, selection } = this.host;
    const ctx: CommandContext = {
      doc, view, selection, vars: this.vars,
      get tx(): Transaction { if (!tx) throw new Error(`${def.name} nie ma transakcji`); return tx; },
      print: (m) => this.host.print(m),
      redraw: () => this.host.redraw(),
      ui: (a) => this.host.ui(a),
      solve: (job) => { if (!this.host.solve) throw new Error('silnik 3D jest niedostępny'); return this.host.solve(job); },
    };
    const frame: Frame = { def, script: def.run(ctx), ask: { kind: 'text', prompt: '' }, tx, ctx };
    if (!def.transparent) this.last = def.name;
    this.frames.push(frame);
    this.advance(frame, null);
    return true;
  }

  private advance(frame: Frame, answer: Answer | null): void {
    let step: IteratorResult<Ask, void>;
    try {
      // Pierwsze next() nie przekazuje wartości; generator zaczyna od początku.
      step = answer ? frame.script.next(answer) : frame.script.next();
    } catch (e) {
      frame.tx?.rollback();
      this.frames = this.frames.filter((f) => f !== frame);
      this.host.print(`Błąd komendy ${frame.def.name}: ${e instanceof Error ? e.message : String(e)}`);
      this.host.changed();
      return;
    }
    if (step.done) {
      frame.tx?.commit();
      this.frames = this.frames.filter((f) => f !== frame);
    } else {
      frame.ask = step.value;
      if (step.value.kind === 'wait') {
        const ask = step.value;
        // Po Esc albo starcie innej komendy wynik nie może już wpaść do rysunku.
        const live = () => this.frames.includes(frame) && frame.ask === ask;
        ask.task.done.then(
          (result) => { if (live()) this.advance(frame, { t: 'done', result }); },
          (e: unknown) => {
            if (!live()) return;
            const message = e instanceof Error ? e.message : String(e);
            this.advance(frame, { t: 'failed', message });
            this.host.failed?.(message);
          },
        );
      }
      // Wcześniejsze zaznaczenie wystarcza za odpowiedź na „wybierz obiekty”.
      if (step.value.kind === 'select' && !answer && this.editableSelection().length) { this.advance(frame, { t: 'enter' }); return; }
    }
    this.host.changed();
  }

  /** Zaznaczenie bez obiektów z warstw zablokowanych i ukrytych. */
  private editableSelection(): Entity[] {
    const { doc, selection } = this.host;
    const locked = selection.entities.filter((e) => !doc.isEditable(e));
    if (locked.length) {
      selection.remove(locked.map((e) => e.id));
      this.host.print(`Pominięto ${locked.length} na zablokowanych warstwach`);
    }
    return selection.entities;
  }

  answer(a: Answer): void {
    const f = this.top;
    if (!f || f.ask.kind === 'wait') return;
    if (a.t === 'enter' && f.ask.kind === 'select') this.editableSelection();
    this.advance(f, a);
  }

  /** Esc: przywraca stan sprzed komendy (albo zatwierdza ciąg odcinków). */
  cancel(): void {
    const f = this.top;
    if (!f) return;
    this.frames.pop();
    if (f.ask.kind === 'wait') f.ask.task.cancel();
    try { f.script.return(); } catch { /* sprzątanie komendy nie może zablokować Esc */ }
    if (f.def.keepOnCancel) f.tx?.commit(); else f.tx?.rollback();
    this.host.changed();
  }

  /**
   * Tekst z linii komend. Zależnie od pytania to nazwa komendy, opcja, współrzędne albo liczba.
   * cursor wyznacza kierunek, gdy użytkownik poda samą długość.
   */
  submit(raw: string, cursor?: Vec): void {
    const text = raw.trim();
    const f = this.top;
    if (!f) {
      if (text) this.run(text);
      else if (this.last) this.run(this.last);
      return;
    }
    if (text.startsWith("'") && this.find(text.slice(1))?.transparent) { this.run(text); return; }
    const ask = f.ask;
    if (ask.kind === 'wait') { this.host.print('Trwa liczenie. Esc je przerywa'); return; }
    if (!text) { this.answer({ t: 'enter' }); return; }
    if (ask.kind === 'text') {
      const kw = ask.keywords?.find((k) => k.key.toUpperCase() === text.toUpperCase());
      this.answer(kw ? { t: 'key', key: kw.key } : { t: 'text', s: raw });
      return;
    }
    const kw = matchKeyword(ask.keywords, text);
    if (kw) { this.answer({ t: 'key', key: kw.key }); return; }
    if (ask.kind === 'edge' || ask.kind === 'face') {
      const n = parseNumber(text);
      if (n !== null && n > 0) this.answer({ t: 'number', n }); else this.host.print(ask.kind === 'edge' ? 'Wskaż krawędzie w widoku 3D albo wpisz wielkość większą od zera' : 'Wskaż ściany w widoku 3D albo wpisz kąt większy od zera');
      return;
    }
    if (ask.kind === 'number') {
      const n = parseNumber(text);
      if (n === null || (ask.positive && n <= 0)) { this.host.print(ask.positive ? 'Podaj liczbę większą od zera' : 'Podaj liczbę'); return; }
      this.answer({ t: 'number', n: ask.angle ? n * DEG : n });
      return;
    }
    if (ask.kind === 'point') {
      const p = parsePoint(text, ask.base ?? null, cursor);
      if (p) this.answer({ t: 'point', p });
      else this.host.print('Podaj punkt jako x,y, @dx,dy, @długość<kąt albo samą długość');
      return;
    }
    this.host.print(ask.kind === 'pick' ? 'Wskaż obiekt na rysunku' : 'Wybierz obiekty i naciśnij Enter');
  }

  /** Kliknięcie w punkt. Dla pytania o liczbę odległość lub kąt mierzy się od punktu bazowego. */
  click(p: Vec): void {
    const ask = this.ask;
    if (ask?.kind === 'point') this.answer({ t: 'point', p });
    else if (ask?.kind === 'number' && ask.base) {
      const n = measureFrom(ask.base, p, !!ask.angle);
      if (ask.positive && !(n > 0)) this.host.print('Wskaż miejsce dalej od środka albo wpisz liczbę'); else this.answer({ t: 'number', n });
    }
  }

  /** Obiekty podglądu dla położenia kursora. */
  preview(p: Vec): readonly Draft[] {
    const ask = this.ask;
    try {
      if (ask?.kind === 'point') return ask.preview?.(p) ?? [];
      if (ask?.kind === 'number' && ask.base) return ask.preview?.(measureFrom(ask.base, p, !!ask.angle)) ?? [];
    } catch { /* podgląd zdegenerowanej geometrii po prostu się nie pokaże */ }
    return [];
  }
}

const measureFrom = (base: Vec, p: Vec, angle: boolean): number => (angle ? angleOf(sub(p, base)) : dist(base, p));

export function matchKeyword(list: readonly Keyword[] | undefined, text: string): Keyword | undefined {
  const t = text.toUpperCase();
  return list?.find((k) => k.key.toUpperCase() === t) ?? (t.length > 1 ? list?.find((k) => k.label.toUpperCase().startsWith(t)) : undefined);
}

/** Liczba z kropką albo przecinkiem dziesiętnym. */
export function parseNumber(s: string): number | null {
  const t = s.trim().replace(',', '.');
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(t)) return null;
  return Number(t);
}

/**
 * x,y · @dx,dy · @d<kąt · d<kąt · sama długość w kierunku kursora.
 * Przecinek rozdziela współrzędne, więc części dziesiętne podaje się z kropką (albo rozdziela średnikiem).
 */
export function parsePoint(s: string, base: Vec | null, cursor?: Vec): Vec | null {
  const rel = s.startsWith('@');
  const body = rel ? s.slice(1) : s;
  const from = rel ? (base ?? { x: 0, y: 0 }) : { x: 0, y: 0 };
  if (body.includes('<')) {
    const [d, a] = body.split('<').map(parseNumber);
    return d == null || a == null ? null : polar(rel ? from : (base ?? from), a * DEG, d);
  }
  const parts = body.includes(';') ? body.split(';') : body.split(',');
  if (parts.length === 2) {
    const [x, y] = parts.map(parseNumber);
    return x == null || y == null ? null : add(from, { x, y });
  }
  const d = parts.length === 1 ? parseNumber(body) : null;
  if (d === null || !base || !cursor || dist(base, cursor) === 0) return null;
  return add(base, mul(norm(sub(cursor, base)), d));
}

// ── Pomocnicze pytania, żeby komendy czytało się jak scenariusz ────────────────

type PointOpts = Omit<Extract<Ask, { kind: 'point' }>, 'kind' | 'prompt'>;
type NumberOpts = Omit<Extract<Ask, { kind: 'number' }>, 'kind' | 'prompt' | 'def'> & { def?: number };

/** Punkt, klawisz opcji albo null (Enter). */
export function* askPoint(prompt: string, opts: PointOpts = {}): Generator<Ask, Vec | string | null, Answer> {
  for (;;) {
    const a = yield { kind: 'point', prompt, ...opts };
    if (a.t === 'point') return a.p;
    if (a.t === 'key') return a.key;
    if (a.t === 'enter') return null;
  }
}

/** Punkt, którego nie da się pominąć Enterem. */
export function* needPoint(prompt: string, opts: Omit<PointOpts, 'keywords'> = {}): Generator<Ask, Vec, Answer> {
  for (;;) {
    const p = yield* askPoint(prompt, opts);
    if (p && typeof p !== 'string') return p;
  }
}

export function* askNumber(prompt: string, opts: NumberOpts = {}): Generator<Ask, number | string | null, Answer> {
  const { def, ...rest } = opts;
  const shown = def === undefined ? undefined : String(Math.round((opts.angle ? def / DEG : def) * 1e4) / 1e4);
  for (;;) {
    const a = yield { kind: 'number', prompt, ...rest, ...(shown !== undefined && { def: shown }) };
    if (a.t === 'number') return a.n;
    if (a.t === 'key') return a.key;
    if (a.t === 'enter') return def ?? null;
  }
}

export function* askText(prompt: string, def?: string): Generator<Ask, string | null, Answer> {
  const a = yield { kind: 'text', prompt, ...(def !== undefined && { def }) };
  if (a.t === 'text') return a.s;
  if (a.t === 'key') return a.key;
  return def ?? null;
}

/** Zbiór obiektów: wcześniejsze zaznaczenie albo wybór na rysunku. Pusty wybór kończy komendę. */
export function* askObjects(ctx: CommandContext, prompt = 'Wybierz obiekty i naciśnij Enter'): Generator<Ask, Entity[], Answer> {
  for (;;) {
    const a = yield { kind: 'select', prompt, keywords: [{ key: 'W', label: 'Wszystko' }] };
    if (a.t === 'key') {
      ctx.selection.replace([...ctx.doc.entities.values()].filter((e) => ctx.doc.isEditable(e)).map((e) => e.id));
      return ctx.selection.entities;
    }
    if (a.t === 'enter') return ctx.selection.entities;
  }
}

export function* askEntity(
  prompt: string, opts: Omit<Extract<Ask, { kind: 'pick' }>, 'kind' | 'prompt'> = {},
): Generator<Ask, { e: Entity; p: Vec } | string | null, Answer> {
  for (;;) {
    const a = yield { kind: 'pick', prompt, ...opts };
    if (a.t === 'pick') return { e: a.e, p: a.p };
    if (a.t === 'key') return a.key;
    if (a.t === 'enter') return null;
  }
}

