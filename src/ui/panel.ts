import type { Drawing, Transaction } from '../document/document';
import { formatNumber, nominal } from '../document/dimension';
import { TOL_HELP, fitLimits, formatTol, pair, parseTol } from '../document/tolerance';
import { insertable } from '../document/blockEdit';
import { linked } from '../document/dimLinks';
import { finishText, isMark, stands, undocked } from '../document/finish';
import { GEO, isDatum, isFrame, withNormal } from '../document/gtol';
import { chooseHoles } from '../commands/holeEdit';
import { holdThickness } from '../commands/shell';
import { setBreaks, turnBreaks } from '../document/breaks';
import { setCutouts } from '../document/cutout';
import { setHalf } from '../document/half';
import { patternText } from '../document/holePattern';
import { columns, fromZero, renumbered, viewOf } from '../document/holeTable';
import { describeHole, moveFeature, withIds } from '../document/features';
import { type LidPlan, holdLid } from '../commands/lid';
import { lidNow, lidsOf, shellOf } from '../commands/lidFit';
import { type ScrewChange, holdScrew, placesIn } from '../commands/screws';
import { type Joint, lengthsFor, normsFor, screwFor } from '../document/joints';
import { headOf, screwText } from '../document/screws';
import { WHY_FIXED, thicknessOf } from '../document/hollow';
import { linkedLeader } from '../document/leaderLinks';
import { dockPoint } from '../document/parts';
import { attached } from '../document/hatch';
import { LOOKS } from '../document/looks';
import { asProfile, asSection, isProfile } from '../document/profile';
import { flipSection, viewsOf } from '../document/viewSet';
import { box3, solidSize } from '../document/solid';
import { mul3, shift3 } from '../geometry/mat3d';
import { PAPERS, SCALES, fitModel, paperName, resizeLayout, scaleLabel } from '../document/layout';
import { measure, transform } from '../document/entity';
import { baseName } from '../document/pictures';
import type { View } from '../interaction/view';
import { DEFAULT_LAYER, type BlockDef, type DimEnt, type Detail, type Finish, type HoleTableEnt, type LeaderEnt, type Entity, type ImageEnt, type InsertEnt, type Layer, type Layout, MODEL, type PartsEnt, type Settings, type SolidEnt, UNIT_MM, type Units, type ViewEnt, type ScrewMark } from '../document/types';
import { rotation, scaling } from '../geometry/mat';
import { DEG, angleOf, dist } from '../geometry/vec';
import type { CommandManager, Selection } from '../interaction/command';
import { HATCHES, LINETYPES, WEIGHTS } from '../render/patterns';
import { $, h, icon } from './dom';
import { ICONS } from './icons';

const typeName = (e: Entity): string => (isMark(e) ? 'Znak chropowatości' : isFrame(e) ? 'Ramka tolerancji' : isDatum(e) ? 'Baza' : e.type === 'view' && e.detail ? 'Szczegół' : TYPE_NAMES[e.type]);
const TYPE_NAMES: Record<Entity['type'], string> = {
  solid: 'Bryła', line: 'Linia', polyline: 'Polilinia', circle: 'Okrąg', arc: 'Łuk', ellipse: 'Elipsa', point: 'Punkt',
  text: 'Tekst', hatch: 'Kreskowanie', dim: 'Wymiar', insert: 'Wstawienie bloku', viewport: 'Rzut modelu', view: 'Rzut brył', image: 'Obraz', leader: 'Odnośnik', parts: 'Wykaz części', holes: 'Tabela otworów',
};
const VARIES = '*różne*';
/** Zmiana z old na next, przeniesiona na nowszy stan tego samego obiektu. */
function rebased(old: Entity, next: Entity, now: Entity): Entity {
  const [a, b, out] = [old, next, { ...now }] as unknown as [Record<string, unknown>, Record<string, unknown>, Record<string, unknown>];
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (a[k] !== b[k]) { if (k in b) out[k] = b[k]; else delete out[k]; }
  return out as unknown as Entity;
}
const isField = (e: unknown): e is HTMLInputElement | HTMLTextAreaElement => e instanceof HTMLTextAreaElement || (e instanceof HTMLInputElement && !['checkbox', 'radio', 'color'].includes(e.type));

/** Czynności, które wykonuje okno programu, a nie sam panel. */
export interface PanelHost {
  /** Zatwierdza to, co jest w toku (widok w rzucie), zanim panel zmieni rysunek. */
  settle(): void;
  adjust(id: number): void;
  /** Pokazuje całą kartkę, np. po zmianie formatu. */
  fit(): void;
  plot(): void;
  removeSheet(id: number): void;
  copySheet(id: number): void;
  editFrame(e: LeaderEnt): void;
  editParts(e: PartsEnt): void;
  saveHoles(e: HoleTableEnt): void;
  /** Otwiera wybór pliku, który zastąpi ten obraz. */
  pickPicture(e: ImageEnt): void;
}

/** Prawy panel: właściwości zaznaczenia (albo rysunku), warstwy i bloki. */
export class Panel {
  private readonly root = $('panel');
  private queued = false;

  constructor(
    private readonly doc: Drawing, private readonly view: View, private readonly sel: Selection, private readonly cad: CommandManager,
    private readonly say: (m: string) => void,
    private readonly host: PanelHost,
  ) {
    doc.onChange(() => this.update());
    sel.onChange(() => this.update());
    this.root.addEventListener('focusin', (e) => { this.started = isField(e.target) ? e.target.value : null; });
    this.render();
  }

  /** Wartość pola w chwili, gdy ktoś do niego wszedł. */
  private started: string | null = null;

  update(): void {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.render();
    });
  }

  private render(): void {
    // Przerysowanie nie może zabrać kursora z pola, w którym ktoś właśnie pisze.
    const active = document.activeElement as HTMLElement | null;
    const id = active && this.root.contains(active) ? active.id : '';
    const { started } = this;
    const top = this.root.scrollTop;
    this.root.replaceChildren(this.sel.size ? this.selection() : this.doc.layout ? this.sheet(this.doc.layout) : this.drawing(), this.layers(), this.blocks());
    this.root.scrollTop = top;
    if (!id) return;
    const next = document.getElementById(id);
    next?.focus({ preventScroll: true });
    // Rysunek mógł się zmienić gdzie indziej, na przykład po przeliczeniu rzutów. Wpis i kursor zostają, chyba że zmieniło się samo pole.
    if (!isField(active) || !isField(next)) return;
    if (next.value === started) next.value = active.value;
    if (next.value !== active.value) return;
    if (active.selectionStart !== null) next.setSelectionRange(active.selectionStart, active.selectionEnd);
  }

  focusText(): void {
    this.render();
    (document.getElementById('p-text') as HTMLTextAreaElement | null)?.select();
  }

  private change(name: string, fn: (tx: Transaction) => void): void {
    if (this.cad.active) this.cad.cancel();
    this.host.settle();
    this.doc.transact(name, fn);
  }

  // ── Właściwości ───────────────────────────────────────────────────────────

  private number(id: string, label: string, value: number, set: (n: number) => void, opt: { min?: number; digits?: number } = {}): Node[] {
    const shown = formatNumber(value, opt.digits ?? 4);
    const input = h('input', {
      id, class: 'n', inputMode: 'decimal', value: shown, autocomplete: 'off',
      onchange: () => {
        const n = Number(input.value.trim().replace(',', '.'));
        if (input.value.trim() === '' || !Number.isFinite(n) || (opt.min !== undefined && n < opt.min)) { input.value = shown; this.say('Nieprawidłowa wartość'); return; }
        set(n);
      },
      onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') input.blur(); },
    });
    return [h('label', { htmlFor: id }, label), input];
  }

  private choice(id: string, label: string, value: string | null, options: readonly (readonly [string, string])[], set: (v: string) => void): Node[] {
    const missing = value === null || !options.some(([k]) => k === value);
    const s = h('select', { id, onchange: () => set(s.value) }, ...(missing ? [h('option', { value: '', selected: true, disabled: true }, value ?? VARIES)] : []), ...options.map(([k, t]) => h('option', { value: k, selected: k === value }, t)));
    return [h('label', { htmlFor: id }, label), s];
  }

  private linetypes(): (readonly [string, string])[] {
    const own = this.doc.linetypes;
    return [...Object.entries(LINETYPES).filter(([k]) => !own.has(k)).map(([k, t]) => [k, t.label] as const), ...[...own.values()].map((t) => [t.name, t.name] as const)];
  }

  private selection(): HTMLElement {
    const list = this.sel.entities;
    const same = <T>(get: (e: Entity) => T): T | undefined => { const v = get(list[0]!); return list.every((e) => get(e) === v) ? v : undefined; };
    const setAll = (name: string, patch: Partial<Pick<Entity, 'layer' | 'color' | 'linetype' | 'weight'>>) => this.change(name, (tx) => { for (const e of list) if (this.doc.isEditable(e)) tx.replace({ ...e, ...patch } as Entity); });
    const one = list.length === 1 ? list[0]! : null;
    const kinds = [...new Set(list.map(typeName))];
    const color = same((e) => e.color);
    const ref = this.doc.layerOf(list[0]!);
    const picker = h('input', { id: 'p-color', type: 'color', 'aria-label': 'Kolor', value: toHex(color ?? ref.color), onchange: () => setAll('Kolor', { color: picker.value }) });
    const weight = same((e) => e.weight);
    const type = same((e) => e.linetype);
    return h('section', {},
      h('h2', {}, one ? typeName(one) : `Zaznaczone: ${list.length}`, h('button', { type: 'button', onclick: () => this.sel.clear() }, 'Odznacz')),
      one ? null : h('p', {}, kinds.join(', ')),
      h('div', { class: 'fields' },
        ...this.choice('p-layer', 'Warstwa', same((e) => e.layer) ?? null, [...this.doc.layers.keys()].map((n) => [n, n] as const), (layer) => setAll('Warstwa', { layer })),
        h('label', { htmlFor: 'p-color' }, 'Kolor'),
        h('div', { class: 'color' }, picker, h('button', { type: 'button', class: 'btn', disabled: color === null, onclick: () => setAll('Kolor', { color: null }) }, color === undefined ? VARIES : color === null ? 'Z warstwy' : 'Jak warstwa')),
        ...this.choice('p-lt', 'Typ linii', type === undefined ? null : (type ?? ''), [['', 'Jak warstwa'], ...this.linetypes()], (v) => setAll('Typ linii', { linetype: v || null })),
        ...this.choice('p-lw', 'Grubość', weight === undefined ? null : weight === null ? '' : String(weight), [['', 'Jak warstwa'], ...WEIGHTS.map((w) => [String(w.mm), `${pl(w.mm)} mm`] as const)], (v) => setAll('Grubość', { weight: v ? Number(v) : null })),
        ...(one ? this.geometry(one) : []),
      ));
  }

  private geometry(e: Entity): Node[] {
    const put = (next: Entity) => {
      if (!this.doc.isEditable(e)) { this.say('Warstwa jest zablokowana'); return; }
      // Panel odświeża się w następnej klatce, więc obiekt mógł się już zmienić: przenosimy tylko to, co zmieniło to pole.
      const now = this.doc.entities.get(e.id);
      if (now) this.change('Właściwości', (tx) => tx.replace(now === e ? next : rebased(e, next, now)));
    };
    const row = (label: string, text: string): Node[] => [h('label', {}, label), h('output', {}, text)];
    const f = (n: number) => pl(Number(formatNumber(n, 3)));
    const { units } = this.doc.settings;
    const m = measure(e, this.doc);
    const totals = m ? [...row('Długość', `${f(m.length)} ${units}`), ...(m.area !== null ? row('Pole', `${f(m.area)} ${units}²`) : [])] : [];
    const text = (id: string, label: string, value: string, set: (s: string) => void, hint = ''): Node[] => {
      const t = h('textarea', { id, value, rows: 2, placeholder: hint, onchange: () => set(t.value) });
      return [h('label', { htmlFor: id }, label), t];
    };
    const xy = (id: string, name: string, p: { x: number; y: number }, set: (p: { x: number; y: number }) => void) => [
      ...this.number(`${id}x`, `${name} X`, p.x, (x) => set({ x, y: p.y })), ...this.number(`${id}y`, `${name} Y`, p.y, (y) => set({ x: p.x, y })),
    ];
    switch (e.type) {
      case 'line': return [...xy('p-a', 'Początek', e.a, (a) => put({ ...e, a })), ...xy('p-b', 'Koniec', e.b, (b) => put({ ...e, b })), ...totals];
      case 'circle': return [
        ...xy('p-c', 'Środek', e.c, (c) => put({ ...e, c })),
        ...this.number('p-r', 'Promień', e.r, (r) => r > 0 && put({ ...e, r }), { min: 0 }),
        ...this.number('p-d', 'Średnica', e.r * 2, (d) => d > 0 && put({ ...e, r: d / 2 }), { min: 0 }), ...totals,
      ];
      case 'arc': return [
        ...xy('p-c', 'Środek', e.c, (c) => put({ ...e, c })),
        ...this.number('p-r', 'Promień', e.r, (r) => r > 0 && put({ ...e, r }), { min: 0 }),
        ...this.number('p-a0', 'Kąt od [°]', e.a0 / DEG, (a) => put({ ...e, a0: a * DEG })),
        ...this.number('p-a1', 'Kąt do [°]', e.a1 / DEG, (a) => put({ ...e, a1: a * DEG })), ...totals,
      ];
      case 'polyline': {
        const box = h('input', { id: 'p-closed', type: 'checkbox', checked: e.closed, onchange: () => put({ ...e, closed: box.checked }) });
        const wide = e.pts[0]?.wide?.[0] ?? 0;
        const even = e.pts.every((p) => (p.wide?.[0] ?? 0) === wide && (p.wide?.[1] ?? 0) === wide);
        return [...(even ? this.number('p-wide', 'Szerokość', wide, (n) => put({ ...e, pts: e.pts.map(({ wide: _, ...p }) => (n > 0 ? { ...p, wide: [n, n] as const } : p)) }), { min: 0 }) : row('Szerokość', 'zmienna')),
          ...row('Wierzchołki', String(e.pts.length)), h('label', { htmlFor: 'p-closed' }, 'Zamknięta'), box, ...totals];
      }
      case 'text': return [
        ...text('p-text', 'Treść', e.text, (s) => s.trim() && put({ ...e, text: s })),
        ...this.number('p-h', 'Wysokość', e.h, (n) => n > 0 && put({ ...e, h: n }), { min: 0 }),
        ...this.number('p-rot', 'Obrót [°]', e.rot / DEG, (a) => put({ ...e, rot: a * DEG })),
        ...this.choice('p-ha', 'Wyrównanie', e.ha, [['left', 'Do lewej'], ['center', 'Do środka'], ['right', 'Do prawej']], (v) => put({ ...e, ha: v as typeof e.ha })),
      ];
      case 'dim': return [...text('p-text', 'Tekst', e.text ?? '', (s) => { const { text: _, ...rest } = e; put(s.trim() ? { ...e, text: s } : rest as Entity); }, 'puste = pomiar, <> = wartość'),
        ...this.tolerance(e, put),
        ...(e.kind === 'linear' || e.kind === 'aligned' ? this.check('p-half', 'Połówkowy', !!e.half, (on) => { const { half: _, ...rest } = e; put(on ? { ...rest, half: true } : rest); }) : []),
        ...row('Powiązanie', e.links ? 'podąża za obiektem' : 'brak'),
        h('div', { class: 'buttons wide' }, ...(e.links
          ? [
            h('button', { type: 'button', class: 'btn', onclick: () => this.sel.replace(new Set(Object.values(e.links!))) }, 'Zaznacz obiekt'),
            h('button', { type: 'button', class: 'btn', title: 'Wymiar przestanie podążać za obiektem', onclick: () => { const { links: _, ...rest } = e; put(rest as Entity); } }, 'Odłącz'),
          ]
          : [h('button', { type: 'button', class: 'btn', onclick: () => { const next = linked(this.doc, e); if (next === e) this.say('Punkty wymiaru nie stoją na końcach, środkach ani okręgach obiektów'); else put(next); } }, 'Powiąż z obiektem')])),
      ];
      case 'parts': return [
        ...row('Pozycje', String(e.rows.length)),
        h('button', { type: 'button', class: 'btn main wide', disabled: !this.doc.isEditable(e), onclick: () => this.host.editParts(e) }, 'Edytuj wykaz'),
        ...(this.doc.layout ? this.check('p-dock', this.doc.layout.frame ? 'Nad tabelką' : 'W rogu', !!e.dock, (on) => { const { dock: _, ...rest } = e; put(on ? { ...rest, dock: true, up: true, p: dockPoint(this.doc.layout!, e.cols) } : rest); }) : []),
        ...(e.dock ? [] : [...xy('p-p', 'Róg', e.p, (p) => put({ ...e, p })), ...this.choice('p-up', 'Wiersze', e.up ? 'up' : 'down', [['up', 'W górę, nagłówek na dole'], ['down', 'W dół, nagłówek na górze']], (s) => put({ ...e, up: s === 'up' }))]),
        ...this.number('p-size', 'Wielkość', e.size ?? 1, (n) => { const { size: _, ...rest } = e; if (n > 0) put(n === 1 ? rest : { ...rest, size: n }); }, { min: 0 }),
      ];
      case 'holes': {
        const view = viewOf(this.doc, e);
        const button = (label: string, title: string, run: () => void) => h('button', { type: 'button', class: 'btn', title, disabled: !this.doc.isEditable(e), onclick: run }, label);
        return [
          ...row('Otwory', String(e.rows.length)),
          ...row('Rzut', view ? LOOKS[view.look].label.toLowerCase() : 'brak'),
          ...row('Punkt zerowy', e.corner ? 'lewy dolny róg' : 'wskazany'),
          h('div', { class: 'buttons wide' },
            button('Przenieś zero', 'Wskazujesz punkt, od którego liczą się X i Y', () => this.cad.run('HOLETABLE')),
            ...(e.corner ? [] : [button('Zero w rogu', 'Punkt zerowy wraca do lewego dolnego rogu rzutu', () => put(fromZero(this.doc, e, null)))]),
            button('Numeruj od nowa', 'Nadaje numery od początku, bez przerw po usuniętych otworach', () => put(renumbered(e))),
            h('button', { type: 'button', class: 'btn', onclick: () => this.host.saveHoles(e) }, 'Zapisz CSV')),
          ...this.number('p-split', 'Wierszy w kol.', e.split ?? e.rows.length, (n) => { if (n >= 1 && this.doc.layout) put(columns(e, n, this.doc.layout, this.doc.settings)); }, { min: 1 }),
          ...xy('p-p', 'Róg', e.p, (p) => put({ ...e, p })),
          ...this.number('p-size', 'Wielkość', e.size ?? 1, (n) => { const { size: _, ...rest } = e; if (n > 0) put(n === 1 ? rest : { ...rest, size: n }); }, { min: 0 }),
        ];
      }
      case 'leader': if (isMark(e)) return this.surface(e, put); if (isFrame(e) || isDatum(e)) return this.geometric(e, put); return [
        ...text('p-text', e.look === 'circle' ? 'Numer' : 'Opis', e.text, (s) => { const { hole: _, ...own } = e; if (s.trim() && s.trim() !== e.text) put({ ...own, text: s.trim() }); }, e.hole ? 'liczy się z bryły' : ''),
        ...(e.hole ? row('Treść', 'zmienia się z bryłą') : []),
        ...this.choice('p-look', 'Wygląd', e.look ?? '', [['', 'Tekst nad półką'], ['side', 'Tekst obok linii'], ['circle', 'Numer w kółku']], (s) => { const { look: _, ...rest } = e; put(s ? { ...rest, look: s as 'side' | 'circle' } : rest); }),
        ...this.choice('p-end', 'Koniec linii', e.end ?? '', [['', 'Strzałka'], ['dot', 'Kropka'], ['none', 'Bez znaku']], (s) => { const { end: _, ...rest } = e; put(s ? { ...rest, end: s as 'dot' | 'none' } : rest); }),
        ...(e.look === 'circle' ? [] : this.choice('p-side', 'Strona', e.side ?? '', [['', 'Od obiektu'], ['left', 'Lewa'], ['right', 'Prawa']], (s) => { const { side: _, ...rest } = e; put(s ? { ...rest, side: s as 'left' | 'right' } : rest); })),
        ...this.number('p-size', 'Wielkość', e.size ?? 1, (n) => { const { size: _, ...rest } = e; if (n > 0) put(n === 1 ? rest : { ...rest, size: n }); }, { min: 0 }),
        ...row('Strzałki', String(e.tips.length)),
        ...row('Powiązanie', !e.links ? 'brak' : Object.keys(e.links).length < e.tips.length ? `${Object.keys(e.links).length} z ${e.tips.length}` : 'podąża za obiektem'),
        h('div', { class: 'buttons wide' },
          h('button', { type: 'button', class: 'btn', onclick: () => this.cad.run('LEADERADD') }, 'Dodaj strzałkę'),
          h('button', { type: 'button', class: 'btn', disabled: e.tips.length < 2, onclick: () => { const { links = {}, ...rest } = e; const last = e.tips.length - 1; const kept = Object.fromEntries(Object.entries(links).filter(([k]) => Number(k) < last)); put({ ...rest, tips: e.tips.slice(0, -1), ...(Object.keys(kept).length && { links: kept }) }); } }, 'Usuń ostatnią'),
          ...(e.links
            ? [
              h('button', { type: 'button', class: 'btn', onclick: () => this.sel.replace(new Set(Object.values(e.links!))) }, 'Zaznacz obiekt'),
              h('button', { type: 'button', class: 'btn', title: 'Strzałka przestanie podążać za obiektem', onclick: () => { const { links: _, ...rest } = e; put(rest); } }, 'Odłącz'),
            ]
            : [h('button', { type: 'button', class: 'btn', onclick: () => { const next = linkedLeader(this.doc, e); if (next === e) this.say('Strzałka nie wskazuje żadnego obiektu'); else put(next); } }, 'Powiąż z obiektem')])),
      ];
      case 'hatch': return [
        ...this.choice('p-pat', 'Wzór', e.pattern, Object.entries(HATCHES).map(([k, t]) => [k, t.label] as const), (pattern) => { const { lines: _, ...rest } = e; put({ ...rest, pattern }); }),
        ...this.number('p-hs', 'Skala', e.scale, (n) => n > 0 && put({ ...e, scale: n }), { min: 0 }),
        ...this.number('p-ang', 'Kąt [°]', e.angle / DEG, (a) => put({ ...e, angle: a * DEG })), ...totals.slice(2),
        ...row('Obrys', e.assoc ? `powiązany (${e.assoc.length})` : 'bez powiązania'),
        h('div', { class: 'buttons wide' }, ...(e.assoc
          ? [
            h('button', { type: 'button', class: 'btn', onclick: () => this.sel.replace(e.assoc!) }, 'Zaznacz obrys'),
            h('button', { type: 'button', class: 'btn', title: 'Kreskowanie przestanie podążać za obrysem', onclick: () => { const { assoc: _, ...rest } = e; put(rest as Entity); } }, 'Odłącz'),
          ]
          : [h('button', { type: 'button', class: 'btn', onclick: () => { const next = attached(this.doc, e); if (next) put(next); else this.say('Wokół tego kreskowania nie ma zamkniętego obrysu'); } }, 'Powiąż z obrysem')])),
      ];
      case 'insert': return [
        ...row('Blok', e.block), h('button', { type: 'button', class: 'btn wide', disabled: !this.doc.isEditable(e), onclick: () => this.cad.run('BEDIT') }, 'Edytuj blok'), ...xy('p-p', 'Punkt', e.p, (p) => put({ ...e, p })),
        ...this.number('p-sx', 'Skala X', e.sx, (n) => n !== 0 && put({ ...e, sx: n })), ...this.number('p-sy', 'Skala Y', e.sy, (n) => n !== 0 && put({ ...e, sy: n })),
        ...this.number('p-rot', 'Obrót [°]', e.rot / DEG, (a) => put({ ...e, rot: a * DEG })),
      ];
      case 'ellipse': return [
        ...xy('p-c', 'Środek', e.c, (c) => put({ ...e, c })),
        ...row('Półosie', `${f(dist(e.major, { x: 0, y: 0 }))} i ${f(dist(e.major, { x: 0, y: 0 }) * e.ratio)}`), ...totals,
      ];
      case 'viewport': return [
        ...this.choice('v-scale', 'Skala', String(e.scale), scaleOptions(e.scale), (v) => put({ ...e, scale: Number(v) })),
        ...this.number('v-w', 'Szerokość', e.w, (w) => w >= 1 && put({ ...e, w }), { min: 1, digits: 2 }),
        ...this.number('v-h', 'Wysokość', e.h, (h) => h >= 1 && put({ ...e, h }), { min: 1, digits: 2 }),
        ...this.check('v-border', 'Drukuj obrys', e.border, (border) => put({ ...e, border })),
        h('div', { class: 'buttons wide' },
          h('button', { type: 'button', class: 'btn main', onclick: () => this.host.adjust(e.id) }, 'Ustaw widok'),
          h('button', { type: 'button', class: 'btn', onclick: () => put({ ...e, ...fitModel(this.doc, e) }) }, 'Cały rysunek')),
        h('label', { class: 'top' }, 'Warstwy w rzucie'),
        h('div', { class: 'checks' }, ...[...this.doc.layers.values()].map((l) => {
          const box = h('input', { type: 'checkbox', checked: l.visible && !e.hidden.includes(l.name), disabled: !l.visible, onchange: () => put({ ...e, hidden: box.checked ? e.hidden.filter((n) => n !== l.name) : [...e.hidden, l.name] }) });
          return h('label', { title: l.visible ? '' : 'Warstwa jest ukryta w całym rysunku' }, box, l.name);
        })),
      ];
      case 'solid': {
        const b = box3(e);
        const { volume, area } = solidSize(e);
        if (e.shape.screw) return this.screw(e, e.shape.screw);
        return [
          ...this.number('p-z', 'Podstawa na wys.', b.minZ, (z) => put({ ...e, m: mul3(shift3(0, 0, z - b.minZ), e.m) })),
          ...row('Wymiary', [b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ].map(f).join(' × ')),
          ...row('Objętość', `${f(volume)} ${units}³`), ...row('Powierzchnia', `${f(area)} ${units}²`),
          ...(e.shape.brep ? [] : row('Rodzaj', 'siatka: bez składania i STEP')),
          ...this.thickness(e),
          ...this.lid(e),
          ...this.holes(e),
          ...(e.shape.brep ? [h('div', { class: 'buttons wide' }, h('button', { type: 'button', class: 'btn', onclick: () => this.cad.run('HOLE') }, 'Dodaj otwory'), h('button', { type: 'button', class: 'btn', title: 'Rowek pod wpust, zwykły rowek, kieszeń prostokątna albo rowek w piaście', onclick: () => this.cad.run('POCKET') }, 'Dodaj kieszeń'), h('button', { type: 'button', class: 'btn', title: 'Materiał rosnący od ściany bryły na podaną wysokość, z narysowanego obrysu', onclick: () => this.cad.run('BOSS') }, 'Dodaj nadlew'), h('button', { type: 'button', class: 'btn', title: 'Cienka ściana o prostym albo ukośnym grzbiecie, która wzmacnia bryłę', onclick: () => this.cad.run('RIB') }, 'Dodaj żebro'), h('button', { type: 'button', class: 'btn', title: 'Ściany boczne pochylone do środka, żeby odlew dał się wyjąć z formy', onclick: () => this.cad.run('DRAFTFACE') }, 'Pochyl ściany'), ...(e.shape.hollow ? [h('button', { type: 'button', class: 'btn', title: 'Osobna bryła, która zamyka otwarcie: płyta z rantem wchodzącym do środka', onclick: () => this.cad.run('LID') }, lidsOf(this.doc, e).length ? 'Zmień pokrywę' : 'Dodaj pokrywę'), h('button', { type: 'button', class: 'btn', title: 'Słupki z gwintem w skorupie i otwory na śruby w pokrywie', onclick: () => this.cad.run('BOLT') }, lidsOf(this.doc, e).some((x) => x.shape.cover!.bolts) ? 'Zmień śruby' : 'Skręć pokrywę')] : [h('button', { type: 'button', class: 'btn', title: 'Bryła wydrążona od środka do ścianek o podanej grubości, z otwartymi ścianami, które wskażesz', onclick: () => this.cad.run('SHELL') }, 'Zrób skorupę')]), h('button', { type: 'button', class: 'btn', title: 'Gwint na istniejącym wałku albo w otworze', onclick: () => this.cad.run('THREAD') }, 'Dodaj gwint'), h('button', { type: 'button', class: 'btn', title: 'Szuka otworów, których program jeszcze nie zna, np. wyciętych walcem', onclick: () => this.cad.run('HOLEFIND') }, 'Rozpoznaj otwory'))] : []),
        ];
      }
      case 'view': return [
        ...(e.detail ? this.detailFields(e, e.detail, put) : e.section ? this.sectionFields(e, put) : this.choice('w-look', 'Widok', e.look, Object.entries(LOOKS).map(([k, l]) => [k, l.label] as const), (look) => { const { half, cutouts: _, ...rest } = e; const next: typeof e = { ...rest, look: look as typeof e.look, ...(half && look !== 'iso' && { half: { axis: half.axis, side: half.side } }) }; put(e.breaks ? setBreaks(next, look === 'iso' ? [] : turnBreaks(LOOKS[e.look], LOOKS[next.look], e.breaks)) : next); })),
        ...(e.section || e.detail || e.look === 'iso' ? [] : [...this.halfFields(e, put), ...this.cutoutFields(e, put)]),
        ...(isProfile(e) && e.section.profile === 'on' ? [] : this.choice('w-scale', 'Skala', String(e.scale), scaleOptions(e.scale), (s) => put({ ...e, scale: Number(s) }))),
        ...(isProfile(e) ? [] : this.check('w-hidden', 'Niewidoczne', e.hidden, (hidden) => put({ ...e, hidden }))),
        ...this.check('w-axes', 'Osie', e.axes, (axes) => put({ ...e, axes })),
        ...(e.detail || isProfile(e) || (e.look === 'iso' && !e.section) ? [] : this.breakFields(e, put)),
        ...row('Bryły', e.sources ? `wybrane (${e.sources.length})` : 'wszystkie'),
        ...(this.doc.views.skipped(e) ? row('Pominięto', `siatki: ${this.doc.views.skipped(e)}`) : []),
      ];
      case 'image': {
        const width = dist({ x: 0, y: 0 }, e.u);
        const height = dist({ x: 0, y: 0 }, e.v);
        const editable = this.doc.isEditable(e);
        const resize = (k: number) => k > 0 && Number.isFinite(k) && put(transform(e, scaling(k, undefined, e.p)));
        return [
          ...row('Plik', baseName(e.picture.name)),
          ...row(e.picture.data ? 'Piksele' : 'Stan', e.picture.data ? `${e.picture.w} × ${e.picture.h}` : 'brak pliku'),
          ...xy('p-p', 'Róg', e.p, (p) => put({ ...e, p })),
          ...this.number('p-w', 'Szerokość', width, (n) => resize(n / width), { min: 0 }),
          ...this.number('p-h', 'Wysokość', height, (n) => resize(n / height), { min: 0 }),
          ...this.number('p-rot', 'Obrót [°]', angleOf(e.u) / DEG, (a) => put(transform(e, rotation(a * DEG - angleOf(e.u), e.p)))),
          ...this.choice('p-fade', 'Wyblaknięcie', String(Math.round((e.fade ?? 0) * 100)), [...new Set([0, 25, 50, 75, Math.round((e.fade ?? 0) * 100)])].sort((a, b) => a - b).map((n) => [String(n), n ? `${n}%` : 'Brak'] as const), (s) => { const { fade: _, ...rest } = e; put(Number(s) ? { ...rest, fade: Number(s) / 100 } : rest); }),
          h('div', { class: 'buttons wide' },
            h('button', { type: 'button', class: `btn${e.picture.data ? '' : ' main'}`, disabled: !editable, onclick: () => this.host.pickPicture(e) }, e.picture.data ? 'Zamień plik' : 'Wskaż plik'),
            h('button', { type: 'button', class: 'btn', disabled: !editable, title: 'Wskaż na obrazie znany wymiar i podaj jego prawdziwą długość', onclick: () => this.cad.run('IMAGESCALE') }, 'Skaluj według wymiaru')),
        ];
      }
      case 'point': return xy('p-p', 'Punkt', e.p, (p) => put({ ...e, p }));
    }
  }

  /** Która połowa rzutu jest przekrojem. */
  private halfFields(e: ViewEnt, put: (next: Entity) => void): Node[] {
    const own = e.half?.at !== undefined || e.half?.depth !== undefined;
    return [
      ...this.choice('w-half', 'Półprzekrój', e.half ? `${e.half.axis}${e.half.side}` : '', [['', 'Brak'], ['x1', 'Po prawej od osi'], ['x-1', 'Po lewej od osi'], ['y-1', 'Pod osią'], ['y1', 'Nad osią']], (s) => {
        const [axis, side] = [s[0] as 'x' | 'y', s.endsWith('-1') ? -1 as const : 1 as const];
        put(setHalf(e, s ? { ...(e.half?.axis === axis ? e.half : { axis }), side } : null));
      }),
      ...(own ? [h('label', {}, 'Oś'), h('output', {}, 'wskazana'), h('div', { class: 'buttons wide' }, h('button', { type: 'button', class: 'btn', title: 'Oś i płaszczyzna przekroju wracają do środka bryły', onclick: () => put(setHalf(e, { axis: e.half!.axis, side: e.half!.side })) }, 'Oś w środku'))] : []),
    ];
  }

  /** Przekroje cząstkowe rzutu. */
  private cutoutFields(e: ViewEnt, put: (next: Entity) => void): Node[] {
    const holes = e.cutouts?.some((c) => c.hole) ? this.doc.views.features(e) : [];
    const { units, comma } = this.doc.modelSettings;
    const list = (e.cutouts ?? []).map((c, i) => {
      const f = c.hole && holes.find((h) => h.owner === c.hole![0] && h.f.id === c.hole![1])?.f;
      const name = c.depth !== undefined ? 'przez wskazany punkt' : f ? `przez otwór ${describeHole(f, UNIT_MM[units], comma ? ',' : '.')}` : 'przez środek bryły';
      return h('li', { class: 'two' }, h('span', {}, name), h('button', { type: 'button', class: 'btn', 'aria-label': `Usuń przekrój cząstkowy ${name}`, onclick: () => put(setCutouts(e, e.cutouts!.filter((_, k) => k !== i))) }, 'Usuń'));
    });
    return list.length ? [h('div', { class: 'wide' }, h('div', { class: 'label' }, 'Przekroje cząstkowe'), h('ul', { class: 'holes' }, ...list))] : [];
  }

  /** Schowane fragmenty rzutu. */
  private breakFields(e: ViewEnt, put: (next: Entity) => void): Node[] {
    const { units } = this.doc.modelSettings;
    const working = this.doc.views.map(e).breaks;
    const list = (e.breaks ?? []).map((z, i) => {
      const name = `${z.axis === 'x' ? 'Poziomo' : 'Pionowo'}: ${pl(Number(formatNumber(z.b - z.a, 2)))} ${units}${working.some((w) => w.axis === z.axis && w.a <= z.a && w.b >= z.b) ? '' : ' (nie działa: poza bryłą)'}`;
      return h('li', { class: 'two' }, h('span', {}, name), h('button', { type: 'button', class: 'btn', 'aria-label': `Usuń przerwanie ${name}`, onclick: () => put(setBreaks(e, e.breaks!.filter((_, k) => k !== i))) }, 'Usuń'));
    });
    return [
      ...(list.length ? [h('div', { class: 'wide' }, h('div', { class: 'label' }, 'Schowane fragmenty'), h('ul', { class: 'holes' }, ...list)),
        ...this.choice('w-tear', 'Linia przerw.', e.tear ?? '', [['', 'Falista'], ['zigzag', 'Z zygzakiem']], (t) => { const { tear: _, ...rest } = e; put(t ? { ...rest, tear: 'zigzag' } : rest); })] : []),
      h('div', { class: 'buttons wide' }, h('button', { type: 'button', class: 'btn', title: 'Chowa środek długiego rzutu; wymiary nadal pokazują prawdziwą długość', onclick: () => this.cad.run('BREAKVIEW') }, 'Przerwij rzut')),
    ];
  }

  private sectionFields(e: ViewEnt, put: (next: Entity) => void): Node[] {
    const s = e.section!;
    const name = h('input', { id: 'w-name', value: s.name, maxlength: 3, autocomplete: 'off', onchange: () => { const n = name.value.trim(); if (n) put({ ...e, section: { ...s, name: n } }); else name.value = s.name; } });
    const kind = (k: string) => {
      const next = k ? asProfile(this.doc, e, k as 'beside' | 'on') : asSection(this.doc, e);
      if (next) put(next); else this.say(this.doc.views.parent(e) ? 'Z tego przekroju nie da się teraz zrobić kładu' : 'Rzut, przez który szedł przekrój, już nie istnieje');
    };
    // Kład stojący na linii cięcia nie ma podpisu, więc litera nic by nie zmieniała.
    const shown = this.doc.views.tie(e) === 'letters';
    return [
      ...(s.path ? [h('label', {}, 'Rodzaj'), h('output', {}, 'Przekrój łamany')] : this.choice('w-kind', 'Rodzaj', s.profile ?? '', [['', 'Przekrój'], ['beside', 'Kład obok rzutu'], ['on', 'Kład na rzucie']], kind)),
      ...(shown ? [h('label', { htmlFor: 'w-name' }, 'Oznaczenie'), name] : []),
      ...this.check('w-follow', s.profile ? 'Kład za otworami' : 'Linia za otworami', !s.fixed, (on) => { const { fixed: _, ...rest } = s; put({ ...e, section: on ? rest : { ...rest, fixed: true } }); }),
      h('div', { class: 'buttons wide' }, h('button', { type: 'button', class: 'btn', onclick: () => { const next = flipSection(this.doc, e); if (next) put(next); else this.say('Rzut, przez który szedł przekrój, już nie istnieje'); } }, 'Odwróć kierunek')),
    ];
  }

  private detailFields(e: ViewEnt, d: Detail, put: (next: Entity) => void): Node[] {
    const name = h('input', { id: 'w-name', value: d.name, maxlength: 3, autocomplete: 'off', onchange: () => { const n = name.value.trim(); if (n) put({ ...e, detail: { ...d, name: n } }); else name.value = d.name; } });
    const on = this.doc.views.parent(e);
    return [
      h('label', { htmlFor: 'w-name' }, 'Oznaczenie'), name,
      ...this.number('w-r', `Promień [${this.doc.modelSettings.units}]`, d.r, (r) => r > 0 && put({ ...e, detail: { ...d, r } }), { min: 0 }),
      ...(on ? [h('div', { class: 'buttons wide' }, h('button', { type: 'button', class: 'btn', title: 'Rzut, na którym jest kółko', onclick: () => this.sel.replace([on.id]) }, 'Zaznacz rzut'))] : [h('label', {}, 'Rzut'), h('output', {}, 'usunięty')]),
    ];
  }

  private check(id: string, label: string, value: boolean, set: (v: boolean) => void): Node[] {
    const box = h('input', { id, type: 'checkbox', checked: value, onchange: () => set(box.checked) });
    return [h('label', { htmlFor: id }, label), box];
  }

  /** Na arkuszu bez zaznaczenia panel pokazuje kartkę i pola tabelki. */
  private sheet(l: Layout): HTMLElement {
    const set = (patch: Partial<Layout>) => this.change('Arkusz', (tx) => tx.setLayout({ ...l, ...patch }));
    const size = (patch: Pick<Partial<Layout>, 'width' | 'height' | 'frame'>) => {
      this.change('Format arkusza', (tx) => resizeLayout(this.doc, tx, l, patch));
      if (patch.width) this.host.fit();
    };
    const text = (id: string, label: string, value: string, key: 'title' | 'author' | 'date'): Node[] => {
      const t = h('input', { id, value, maxlength: 80, autocomplete: 'off', onchange: () => set({ [key]: t.value }), onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') t.blur(); } });
      return [h('label', { htmlFor: id }, label), t];
    };
    const name = h('input', {
      id: 's-name', value: l.name, maxlength: 60, autocomplete: 'off', onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') name.blur(); },
      onchange: () => {
        const to = name.value.trim();
        const taken = this.doc.layoutList.some((o) => o.id !== l.id && o.name.toLowerCase() === to.toLowerCase());
        if (!to || taken || to.toLowerCase() === 'model') { if (to) this.say(`Nazwa „${to}” jest już zajęta`); name.value = l.name; } else set({ name: to });
      },
    });
    const wide = l.width >= l.height;
    const paper = paperName(l.width, l.height);
    return h('section', {},
      h('h2', {}, 'Arkusz', h('button', { type: 'button', onclick: () => this.host.plot() }, 'Zapisz PDF')),
      h('div', { class: 'fields' },
        h('label', { htmlFor: 's-name' }, 'Nazwa'), name,
        ...this.choice('s-paper', 'Format', paper, Object.keys(PAPERS).map((p) => [p, p] as const), (p) => { const [a, b] = PAPERS[p]!; size(wide ? { width: b, height: a } : { width: a, height: b }); }),
        ...this.choice('s-dir', 'Orientacja', wide ? 'h' : 'v', [['h', 'Pozioma'], ['v', 'Pionowa']], (v) => (v === 'h') !== wide && size({ width: l.height, height: l.width })),
        ...this.check('s-frame', 'Ramka i tabelka', l.frame, (frame) => size({ frame })),
        ...(l.frame ? [...text('s-title', 'Tytuł', l.title, 'title'), ...text('s-author', 'Autor', l.author, 'author'), ...text('s-date', 'Data', l.date, 'date')] : []),
      ),
      h('div', { class: 'buttons' },
        h('button', { type: 'button', class: 'btn main', onclick: () => this.cad.run('MVIEW') }, 'Rzut modelu'),
        h('button', { type: 'button', class: 'btn', title: 'Widoki brył z przodu, z góry i z boku', onclick: () => this.cad.run('VIEWBASE') }, 'Rzuty brył'),
        ...(viewsOf(this.doc, l.id).length ? [h('button', { type: 'button', class: 'btn', title: 'Zrób miejsce, gdy rzuty zachodzą na siebie, na wykaz albo na tabelkę', onclick: () => this.cad.run('ARRANGEVIEWS') }, 'Rozsuń rzuty')] : []),
        h('button', { type: 'button', class: 'btn', onclick: () => this.host.copySheet(l.id) }, 'Powiel arkusz'),
        h('button', { type: 'button', class: 'btn', onclick: () => this.host.removeSheet(l.id) }, 'Usuń arkusz')),
      h('p', {}, 'Dwukliknij rzut modelu, żeby ustawić w nim widok i skalę. Kliknij jego obrys, żeby wybrać warstwy albo zmienić rozmiar.'));
  }

  /** Bez zaznaczenia panel pokazuje ustawienia rysunku. */
  private drawing(): HTMLElement {
    const s = this.doc.settings;
    const set = (patch: Partial<Settings>) => this.change('Ustawienia', (tx) => tx.set(patch));
    return h('section', {},
      h('h2', {}, 'Rysunek'),
      h('div', { class: 'fields' },
        ...this.choice('s-units', 'Jednostka', s.units, [['mm', 'milimetr'], ['cm', 'centymetr'], ['m', 'metr'], ['in', 'cal'], ['ft', 'stopa']], (v) => set({ units: v as Units })),
        ...this.choice('s-scale', 'Skala opisu', String(s.annoScale), [...new Set([0.5, 1, 2, 5, 10, 20, 25, 50, 100, 200, 500, 1000, s.annoScale])].sort((a, b) => a - b).map((n) => [String(n), n >= 1 ? `1:${pl(n)}` : `${pl(1 / n)}:1`] as const), (v) => set({ annoScale: Number(v) })),
        ...this.number('s-text', 'Tekst [mm]', s.dimText, (n) => n > 0 && set({ dimText: n }), { min: 0 }),
        ...this.number('s-arrow', 'Strzałki [mm]', s.dimArrow, (n) => n > 0 && set({ dimArrow: n }), { min: 0 }),
        ...this.number('s-dec', 'Po przecinku', s.decimals, (n) => set({ decimals: Math.min(8, Math.round(n)) }), { min: 0 }),
        ...this.choice('s-comma', 'Separator', s.comma ? ',' : '.', [[',', 'przecinek: 12,5'], ['.', 'kropka: 12.5']], (v) => set({ comma: v === ',' })),
      ),
      h('p', {}, 'Skala opisu ustala wielkość wymiarów i wzorów linii. Wybierz tę, w której wydrukujesz rysunek.'));
  }

  /** Lista otworów bryły, jednakowe razem, z przyciskami do zmiany i usunięcia całej grupy. */
  /** Grubość ścianek skorupy: pole do zmiany albo powód, dla którego zmienić się jej nie da. */
  private thickness(e: SolidEnt): Node[] {
    const t = thicknessOf(e);
    if (t === null) return [];
    const { fixed } = e.shape.hollow!;
    if (fixed) return [h('label', {}, 'Ścianka skorupy'), h('output', {}, formatNumber(t, 4).replace('.', this.doc.modelSettings.comma ? ',' : '.')), h('p', { class: 'hint wide' }, `${WHY_FIXED[fixed]}.`)];
    const nodes = this.number('p-shell', 'Ścianka skorupy', t, (n) => {
      // Do czasu wyniku, a także po odmowie, pole pokazuje grubość, którą bryła naprawdę ma.
      (nodes[1] as HTMLInputElement).value = formatNumber(t, 4);
      if (!(n > 0)) { this.say('Grubość ścianki musi być większa od zera'); return; }
      holdThickness({ solid: e.id, t: n });
      this.cad.run('SHELL');
    });
    return nodes;
  }

  /** Śruba: co to jest i na jaką da się ją zamienić w miejscu, w którym siedzi. */
  private screw(e: SolidEnt, mark: ScrewMark): Node[] {
    const mm = UNIT_MM[this.doc.modelSettings.units];
    const own = placesIn({ doc: this.doc }).filter((j) => j.head === e.fastens?.part && j.size === mark.size).sort((a, b) => far(a) - far(b))[0];
    function far(j: Joint) { return Math.hypot(j.at.x - e.m[9], j.at.y - e.m[10], j.at.z - e.m[11]); }
    const change = (c: Omit<ScrewChange, 'id'>) => { holdScrew({ id: e.id, ...c }); this.cad.run('SCREWS'); };
    const name = [h('label', {}, 'Śruba'), h('output', {}, `${mark.norm} ${screwText(mark)}`)];
    if (!own) return [...name, h('p', { class: 'hint wide' }, 'Ta śruba nie siedzi już w żadnym połączeniu. Komenda SRUBY ustawi śruby od nowa.')];
    const lengths = lengthsFor(own, mm);
    const norms = normsFor(own.seat).filter((n) => headOf(n, mark.size));
    return [
      ...name,
      ...(norms.length > 1 ? this.choice('p-screw-norm', 'Łeb', mark.norm, norms.map((n): [string, string] => [n, `${n === 'ISO 4017' ? 'sześciokątny' : 'walcowy z gniazdem'} (${n})`]), (n) => change({ norm: n as ScrewMark['norm'] })) : []),
      ...this.choice('p-screw-length', 'Długość', e.fastens?.length === undefined ? 'auto' : String(mark.length), [['auto', `dobrana: ${screwFor(own, mm, { norm: mark.norm })?.length ?? mark.length} mm`], ...lengths.map((l): [string, string] => [String(l), `${l} mm`])], (l) => change({ length: l === 'auto' ? null : Number(l) })),
      h('p', { class: 'hint wide' }, 'Zmiana dotyczy wszystkich takich samych śrub w tej części.'),
    ];
  }

  /** Wymiary pokrywy, które można poprawić od razu; reszta pary dopasowuje się sama. */
  private lid(e: SolidEnt): Node[] {
    const shell = shellOf(this.doc, e);
    if (!shell) return [];
    const mm = UNIT_MM[this.doc.modelSettings.units];
    const now = lidNow(e, mm);
    const field = (key: keyof LidPlan, label: string): Node[] => {
      const nodes = this.number(`p-lid-${key}`, label, now[key] / mm, (n) => {
        // Do czasu wyniku, a także po odmowie, pole pokazuje wymiar, który pokrywa naprawdę ma.
        (nodes[1] as HTMLInputElement).value = formatNumber(now[key] / mm, 4);
        const zero = key === 'height' || key === 'gap';
        if (!(zero ? n >= 0 : n > 0)) { this.say(zero ? 'Podaj zero albo liczbę dodatnią' : 'Wymiar musi być większy od zera'); return; }
        // Rant dodany do samej płyty potrzebuje jakiejś grubości i luzu.
        const start = key === 'height' && now.height === 0 ? { width: Math.max(now.plate / 2, 1), gap: 0.2 } : {};
        holdLid({ ...now, ...start, [key]: n * mm });
        this.cad.run('LID');
      });
      return nodes;
    };
    return [
      ...field('plate', 'Płyta pokrywy'), ...field('height', 'Wysokość rantu'), ...(now.height > 0 ? [...field('width', 'Grubość rantu'), ...field('gap', 'Luz rantu')] : []),
      h('div', { class: 'buttons wide' },
        h('button', { type: 'button', class: 'btn', title: 'Dopasowuje pokrywę do skorupy po zmianie innej niż grubość ścianki, na przykład po zaokrągleniu krawędzi', onclick: () => { holdLid(now); this.cad.run('LID'); } }, 'Dopasuj'),
        h('button', { type: 'button', class: 'btn', onclick: () => this.cad.run('BOLT') }, e.shape.cover!.bolts ? 'Zmień śruby' : 'Skręć pokrywę'),
        ...(e.shape.cover!.bolts && ![...this.doc.entities.values()].some((x) => x.type === 'solid' && !!x.shape.screw && x.fastens?.part === e.id) ? [h('button', { type: 'button', class: 'btn', title: 'Bryły śrub z norm w otworach pokrywy', onclick: () => this.cad.run('SCREWS') }, 'Wstaw śruby')] : [])),
    ];
  }

  private holes(e: SolidEnt): Node[] {
    const { units, comma } = this.doc.modelSettings;
    const groups = new Map<string, number[]>();
    for (const f of withIds(e.shape.features ?? [])) if (f.kind !== 'stud' || f.thread) { const t = describeHole(moveFeature(f, e.m), UNIT_MM[units], comma ? ',' : '.'); groups.set(t, [...(groups.get(t) ?? []), f.id!]); }
    if (!groups.size) return [];
    const run = (ids: number[], cmd: string) => () => { chooseHoles({ solid: e.id, ids }); this.cad.run(cmd); };
    const fixed = !e.shape.brep || !this.doc.isEditable(e);
    const list = [...groups].map(([t, ids]) => {
      const name = ids.length > 1 ? `${ids.length}× ${t}` : t;
      return h('li', {}, h('span', {}, name),
        h('button', { type: 'button', class: 'btn', disabled: fixed, 'aria-label': `Zmień ${name}`, onclick: run(ids, 'HOLEEDIT') }, 'Zmień'),
        h('button', { type: 'button', class: 'btn', disabled: fixed, 'aria-label': `Usuń ${name}`, onclick: run(ids, 'HOLEERASE') }, 'Usuń'));
    });
    const sets = withIds(e.shape.features ?? []).flatMap((f) => {
      if (!f.pattern) return [];
      const name = patternText(moveFeature(f, e.m).pattern!, units, (n) => pl(Number(formatNumber(n, 2))));
      return [h('li', { class: 'two' }, h('span', {}, name), h('button', { type: 'button', class: 'btn', disabled: fixed, 'aria-label': `Zmień szyk ${name}`, onclick: run([f.id!], 'HOLEPATTERN') }, 'Zmień'))];
    });
    return [h('div', { class: 'wide' }, h('div', { class: 'label' }, 'Elementy bryły'), h('ul', { class: 'holes' }, ...list), ...(sets.length ? [h('div', { class: 'label' }, 'Szyki'), h('ul', { class: 'holes' }, ...sets)] : []))];
  }

  /** Ramka tolerancji albo baza. */
  private geometric(e: LeaderEnt, put: (e: Entity) => void): Node[] {
    const row = (label: string, text: string): Node[] => [h('label', {}, label), h('output', {}, text)];
    const letter = h('input', { id: 'p-text', value: e.text, autocomplete: 'off', onchange: () => {
      const t = letter.value.trim().toUpperCase();
      if (/^[A-Z]{1,2}\d?$/.test(t)) { put({ ...e, text: t }); return; }
      letter.value = e.text; this.say('Baza to jedna lub dwie wielkie litery, np. A');
    } });
    return [
      ...(isFrame(e) ? [
        ...e.frame.rows.flatMap((r) => row(GEO[r.kind].label, [r.value, ...r.refs].join('  '))),
        h('button', { type: 'button', class: 'btn main wide', disabled: !this.doc.isEditable(e), onclick: () => this.host.editFrame(e) }, 'Edytuj ramkę'),
      ] : [h('label', { htmlFor: 'p-text' }, 'Litera'), letter]),
      ...this.number('p-size', 'Wielkość', e.size ?? 1, (n) => { const { size: _, ...rest } = e; if (n > 0) put(n === 1 ? rest : { ...rest, size: n }); }, { min: 0 }),
      ...row('Powiązanie', e.links ? 'podąża za obiektem' : 'brak'),
      h('div', { class: 'buttons wide' },
        ...(isDatum(e) ? [h('button', { type: 'button', class: 'btn', onclick: () => put(withNormal(e, (e.datum.n ?? Math.PI / 2) + Math.PI)) }, 'Druga strona')] : [h('button', { type: 'button', class: 'btn', onclick: () => this.cad.run('LEADERADD') }, 'Dodaj strzałkę')]),
        e.links ? h('button', { type: 'button', class: 'btn', title: 'Przestanie podążać za obiektem', onclick: () => { const { links: _, ...rest } = e; put(rest); } }, 'Odłącz')
          : h('button', { type: 'button', class: 'btn', onclick: () => { const next = linkedLeader(this.doc, e); if (next === e) this.say('W tym miejscu nie ma obiektu'); else put(next); } }, 'Powiąż z obiektem')),
    ];
  }

  private surface(e: LeaderEnt & { finish: Finish }, put: (e: Entity) => void): Node[] {
    const s = this.doc.settings;
    const { finish: f } = e;
    const patch = (next: Finish) => put({ ...e, finish: next });
    const value = h('textarea', { id: 'p-text', rows: Math.min(4, Math.max(2, e.text.split('\n').length)), value: e.text, placeholder: 'Ra 3,2', onchange: () => put({ ...e, text: finishText(value.value, s) }) });
    const method = h('input', { id: 'p-method', value: f.method ?? '', placeholder: 'np. szlifowane', autocomplete: 'off', onchange: () => { const { method: _, ...rest } = f; const m = method.value.trim(); patch(m ? { ...rest, method: m } : rest); } });
    const linked = !!e.links;
    return [
      h('label', { htmlFor: 'p-text' }, 'Chropowatość'), value,
      ...this.choice('p-kind', 'Rodzaj', f.kind, [['cut', 'Z usuwaniem materiału'], ['keep', 'Bez usuwania'], ['any', 'Dowolna obróbka']], (kind) => patch({ ...f, kind: kind as Finish['kind'] })),
      h('label', { htmlFor: 'p-method' }, 'Obróbka'), method,
      ...(f.all && this.doc.layout ? this.check('p-dock', this.doc.layout.frame ? 'Nad tabelką' : 'W rogu', !!f.dock, (on) => patch(on ? { ...f, dock: true } : undocked(f))) : []),
      ...this.number('p-size', 'Wielkość', e.size ?? 1, (n) => { const { size: _, ...rest } = e; if (n > 0) put(n === 1 ? rest : { ...rest, size: n }); }, { min: 0 }),
      h('label', {}, 'Powiązanie'), h('output', {}, f.all ? 'cały rysunek' : linked ? 'podąża za krawędzią' : 'brak'),
      ...(f.all ? [] : [h('div', { class: 'buttons wide' },
        ...(!stands(e) ? [h('button', { type: 'button', class: 'btn', title: 'Znak bez strzałki, wprost na krawędzi', onclick: () => put({ ...e, at: e.tips[0]! }) }, 'Postaw na krawędzi')] : []),
        h('button', { type: 'button', class: 'btn', onclick: () => patch({ ...f, n: (f.n ?? Math.PI / 2) + Math.PI }) }, 'Druga strona'),
        linked ? h('button', { type: 'button', class: 'btn', title: 'Znak przestanie podążać za krawędzią', onclick: () => { const { links: _, ...rest } = e; put(rest as Entity); } }, 'Odłącz')
          : h('button', { type: 'button', class: 'btn', onclick: () => { const next = linkedLeader(this.doc, e); if (next === e) this.say('Znak nie stoi na żadnej krawędzi'); else put(next); } }, 'Powiąż z krawędzią'))]),
    ];
  }

  /** Tolerancja jednym polem: to samo, co wpisuje się na rysunku. */
  private tolerance(e: DimEnt, put: (e: Entity) => void): Node[] {
    const s = this.doc.settings;
    const { tol, ...rest } = e;
    const shown = formatTol(tol, s);
    const input = h('input', { id: 'p-tol', value: shown, placeholder: 'H7, ±0,1, +0,2 -0,1', autocomplete: 'off', onchange: () => {
      const next = parseTol(input.value);
      if (next === null) { this.say(`Nie rozumiem tej tolerancji. Wpisz ${TOL_HELP}`); input.value = shown; return; }
      put(next ? { ...rest, tol: next.t === 'fit' && tol?.t === 'fit' && tol.dev ? { ...next, dev: true } : next.t === 'dev' && tol?.t === 'lim' ? { ...next, t: 'lim' } : next } : rest);
    } });
    const fits = e.kind !== 'radius' && e.kind !== 'angular';
    const limits = tol?.t === 'fit' && fits ? fitLimits(tol.code, nominal(e, s), s) : null;
    const spare = e.text === '(<>)';
    const row = (label: string, text: string): Node[] => [h('label', {}, label), h('output', {}, text)];
    return [
      h('label', { htmlFor: 'p-tol' }, 'Tolerancja'), input,
      ...(tol?.t === 'fit' && !tol.code.includes('/') ? [
        ...(limits ? this.check('p-dev', 'Z odchyłkami', !!tol.dev, (dev) => put({ ...rest, tol: { t: 'fit', code: tol.code, ...(dev && { dev: true as const }) } })) : []),
        ...row('Odchyłki', limits ? (({ up, low }) => `${up} / ${low}`)(pair(limits.up, limits.low, s)) : fits ? 'poza normą dla tego wymiaru' : 'tylko przy średnicy i długości'),
      ] : []),
      ...(tol && tol.t !== 'fit' ? this.check('p-lim', 'Graniczne', tol.t === 'lim', (on) => {
        const [up, low] = tol.t === 'sym' ? [tol.v, -tol.v] : [tol.up, tol.low];
        put({ ...rest, tol: on ? { t: 'lim', up, low } : up === -low ? { t: 'sym', v: up } : { t: 'dev', up, low } });
      }) : []),
      ...(!e.text || spare ? this.check('p-aux', 'Pomocniczy', spare, (on) => { const { text: _, ...plain } = e; put(on ? { ...plain, text: '(<>)' } : plain); }) : []),
    ];
  }

  // ── Warstwy ───────────────────────────────────────────────────────────────

  private layers(): HTMLElement {
    const { doc } = this;
    return h('section', { id: 'layers' },
      h('h2', {}, 'Warstwy', h('button', { type: 'button', onclick: () => this.addLayer() }, 'Dodaj')),
      ...[...doc.layers.values()].map((l) => this.layer(l)));
  }

  private addLayer(): void {
    let n = 1;
    while (this.doc.layers.has(`Warstwa ${n}`)) n++;
    this.change('Nowa warstwa', (tx) => { tx.setLayer({ ...DEFAULT_LAYER, name: `Warstwa ${n}` }); tx.set({ currentLayer: `Warstwa ${n}` }); });
    requestAnimationFrame(() => requestAnimationFrame(() => (document.getElementById('l-name') as HTMLInputElement | null)?.select()));
  }

  private layer(l: Layer): HTMLElement {
    const { doc } = this;
    const current = doc.settings.currentLayer === l.name;
    const set = (patch: Partial<Layer>) => this.change('Warstwa', (tx) => tx.setLayer({ ...l, ...patch }));
    const swatch = h('span', { class: 'swatch' });
    swatch.style.background = l.color === 'fg' ? 'var(--sheet-ink)' : l.color;
    const row = h('div', { class: 'row' }, swatch,
      h('button', { type: 'button', class: `name${l.visible ? '' : ' off'}`, title: 'Ustaw jako bieżącą', 'aria-pressed': String(current), onclick: () => this.change('Bieżąca warstwa', (tx) => tx.set({ currentLayer: l.name })) }, l.name),
      h('button', { type: 'button', class: l.visible ? '' : 'off', 'aria-label': `${l.visible ? 'Ukryj' : 'Pokaż'} warstwę ${l.name}`, title: l.visible ? 'Ukryj' : 'Pokaż', onclick: () => set({ visible: !l.visible }) }, icon(l.visible ? ICONS['eye']! : ICONS['eyeOff']!)),
      h('button', { type: 'button', class: l.locked ? '' : 'off', 'aria-label': `${l.locked ? 'Odblokuj' : 'Zablokuj'} warstwę ${l.name}`, title: l.locked ? 'Odblokuj' : 'Zablokuj', onclick: () => set({ locked: !l.locked }) }, icon(l.locked ? ICONS['lock']! : ICONS['unlock']!)));
    if (!current) return h('div', { class: 'layer' }, row);

    const name = h('input', { id: 'l-name', value: l.name, maxlength: 60, disabled: l.name === '0', onchange: () => this.rename(l, name.value.trim()), onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') name.blur(); } });
    const color = h('input', { id: 'l-color', type: 'color', value: toHex(l.color), onchange: () => set({ color: color.value }) });
    const print = h('input', { id: 'l-print', type: 'checkbox', checked: l.print, onchange: () => set({ print: print.checked }) });
    const pen = h('i');
    pen.style.background = WEIGHTS.find((w) => w.mm === l.weight)?.pen ?? 'transparent';
    const [weightLabel, weight] = this.choice('l-lw', 'Grubość', String(l.weight), WEIGHTS.map((w) => [String(w.mm), `${pl(w.mm)} mm`] as const), (v) => set({ weight: Number(v) }));
    return h('div', { class: 'layer current' }, row, h('div', { class: 'fields' },
      h('label', { htmlFor: 'l-name' }, 'Nazwa'), name,
      h('label', { htmlFor: 'l-color' }, 'Kolor'),
      h('div', { class: 'color' }, color, h('button', { type: 'button', class: 'btn', disabled: l.color === 'fg', title: 'Czarny na jasnym tle, biały na ciemnym', onclick: () => set({ color: 'fg' }) }, 'Czarny/biały')),
      ...this.choice('l-lt', 'Typ linii', l.linetype, this.linetypes(), (linetype) => set({ linetype })),
      weightLabel!, h('div', { class: 'pen' }, pen, weight!),
      h('label', { htmlFor: 'l-print' }, 'Drukuj'), print,
      l.name === '0' ? null : h('button', { type: 'button', class: 'btn wide', onclick: () => this.removeLayer(l) }, 'Usuń warstwę'),
    ));
  }

  private inBlocks(fn: (b: BlockDef) => boolean): boolean { return [...this.doc.blocks.values()].some(fn); }

  private rename(l: Layer, to: string): void {
    if (!to || to === l.name) { this.update(); return; }
    if (this.doc.layers.has(to)) { this.say(`Warstwa „${to}” już istnieje`); this.update(); return; }
    this.change('Zmiana nazwy warstwy', (tx) => {
      const move = (e: Entity): Entity => (e.layer === l.name ? { ...e, layer: to } : e);
      tx.setLayer({ ...l, name: to });
      for (const e of [...this.doc.everything()]) {
        const next = move(e);
        tx.replace(next.type === 'viewport' && next.hidden.includes(l.name) ? { ...next, hidden: next.hidden.map((n) => (n === l.name ? to : n)) } : next);
      }
      for (const b of [...this.doc.blocks.values()]) if (b.entities.some((e) => e.layer === l.name)) tx.setBlock({ ...b, entities: b.entities.map(move) });
      const { session } = this.doc;
      if (session?.insert?.layer === l.name) tx.setSession({ ...session, insert: { ...session.insert, layer: to } });
      if (this.doc.settings.currentLayer === l.name) tx.set({ currentLayer: to });
      tx.removeLayer(l.name);
    });
  }

  private removeLayer(l: Layer): void {
    const n = [...this.doc.everything()].filter((e) => e.layer === l.name).length;
    if (n || this.doc.session?.insert?.layer === l.name || this.inBlocks((b) => b.entities.some((e) => e.layer === l.name))) { this.say(`Warstwa „${l.name}” nie jest pusta. Najpierw przenieś lub usuń jej obiekty`); return; }
    this.change('Usunięcie warstwy', (tx) => {
      tx.set({ currentLayer: '0' });
      for (const e of [...this.doc.everything()]) if (e.type === 'viewport' && e.hidden.includes(l.name)) tx.replace({ ...e, hidden: e.hidden.filter((n) => n !== l.name) });
      tx.removeLayer(l.name);
    });
  }

  // ── Bloki ─────────────────────────────────────────────────────────────────

  /** Otwiera wstawienie najbliższe środka widoku, a gdy blok nie ma wstawień, samą definicję. */
  private editBlock(name: string): void {
    this.host.settle();
    const mine = (e: Entity): e is InsertEnt => e.type === 'insert' && e.block === name && this.doc.isEditable(e);
    // Na arkuszu bez tego bloku przechodzimy do modelu, bo tam najpewniej stoi.
    if (![...this.doc.entities.values()].some(mine)) this.doc.activate(MODEL);
    const { center } = this.view;
    const near = [...this.doc.entities.values()].filter(mine)
      .reduce<InsertEnt | null>((a, e) => (a && dist(a.p, center) <= dist(e.p, center) ? a : e), null);
    if (near) this.sel.replace([near.id]);
    else { this.sel.clear(); this.cad.vars['editBlock'] = name; }
    this.cad.run('BEDIT');
  }

  private blocks(): HTMLElement {
    // Bloki z gwiazdką tworzą się same (tabele, warianty bloków dynamicznych) i nie są do wstawiania.
    const list = [...this.doc.blocks.values()].filter((b) => !b.name.startsWith('*'));
    const uses = new Map<string, number>();
    for (const e of this.doc.everything()) if (e.type === 'insert') uses.set(e.block, (uses.get(e.block) ?? 0) + 1);
    return h('section', {},
      h('h2', {}, 'Bloki', h('button', { type: 'button', onclick: () => this.cad.run('BLOCK') }, 'Utwórz')),
      list.length
        ? h('div', { class: 'blocks' }, ...list.flatMap((b) => [
          h('span', {}, b.name), h('span', { title: 'Liczba wstawień' }, `${uses.get(b.name) ?? 0}×`),
          h('button', { type: 'button', class: 'btn', disabled: !!this.doc.session, onclick: () => this.editBlock(b.name) }, 'Edytuj'),
          h('button', { type: 'button', class: 'btn', disabled: !insertable(this.doc, b.name), onclick: () => { this.cad.vars['block'] = b.name; this.cad.vars['blockFixed'] = 1; this.cad.run('INSERT'); } }, 'Wstaw'),
        ]))
        : h('p', {}, 'Zaznacz obiekty i wybierz „Utwórz”, żeby używać ich wielokrotnie.'));
  }
}

const scaleOptions = (now: number): (readonly [string, string])[] => [...new Set([...SCALES, now])].sort((a, b) => a - b).map((s) => [String(s), scaleLabel(s)] as const);

const pl = (n: number): string => String(Number(n.toPrecision(12))).replace('.', ',');
const toHex = (c: string): string => (c === 'fg' ? (matchMedia('(prefers-color-scheme: dark)').matches ? '#ffffff' : '#000000') : c);
