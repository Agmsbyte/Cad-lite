import { containsBox, union } from '../geometry/bbox';
import { type Mat, mirroring, rotation, scaling, translation } from '../geometry/mat';
import { type Vec, TAU, angleOf, dist, sub, v } from '../geometry/vec';
import { beginBlockEdit, blockProblem, endBlockEdit, insertable, isStretched } from '../document/blockEdit';
import { boundsOf, explode, measure, strip, transform } from '../document/entity';
import { formatNumber } from '../document/dimension';
import { copyEntities, relink } from '../document/hatch';
import { type Draft, type Entity, UNIT_MM } from '../document/types';
import { type CommandContext, type CommandDef, type Script, askEntity, askNumber, askObjects, askPoint, askText, needPoint } from '../interaction/command';
import { chamferLines, edgesNear, extend, filletLines, isTrimmable, join, offset, roundPath, sharedVertex, trim } from './edit';

const MAX_PREVIEW = 400;
const ghost = (list: readonly Entity[], m: Mat): Draft[] => list.slice(0, MAX_PREVIEW).map((e) => strip(transform(e, m)));

function* erase(ctx: CommandContext): Script {
  const list = yield* askObjects(ctx);
  for (const e of list) ctx.tx.erase(e.id);
  if (list.length) ctx.print(`Usunięto: ${list.length}`);
}

function* move(ctx: CommandContext): Script {
  const list = yield* askObjects(ctx);
  if (!list.length) return;
  const a = yield* needPoint('Punkt bazowy');
  const b = yield* needPoint('Punkt docelowy', { base: a, preview: (q) => [...ghost(list, translation(sub(q, a))), { type: 'line', a, b: q }] });
  for (const e of list) ctx.tx.replace(transform(e, translation(sub(b, a))));
}

function* copy(ctx: CommandContext): Script {
  const list = yield* askObjects(ctx);
  if (!list.length) return;
  const a = yield* needPoint('Punkt bazowy');
  for (let first = true; ; first = false) {
    const b = yield* askPoint(first ? 'Punkt docelowy' : 'Następna kopia (Enter kończy)', { base: a, preview: (q) => ghost(list, translation(sub(q, a))) });
    if (!b || typeof b === 'string') return;
    copyEntities(ctx.tx, list, translation(sub(b, a)));
  }
}

function* rotate(ctx: CommandContext): Script {
  const list = yield* askObjects(ctx);
  if (!list.length) return;
  const c = yield* needPoint('Środek obrotu');
  let keep = false;
  for (;;) {
    const a = yield* askNumber(keep ? 'Kąt obrotu kopii w stopniach' : 'Kąt obrotu w stopniach', {
      base: c, angle: true, preview: (n) => ghost(list, rotation(n, c)),
      keywords: [{ key: 'K', label: 'Kopia' }, { key: 'O', label: 'Odniesienie' }],
    });
    if (a === 'K') { keep = true; continue; }
    let angle = a;
    if (a === 'O') {
      const from = yield* askNumber('Kąt odniesienia w stopniach', { base: c, angle: true, def: 0 });
      if (typeof from !== 'number') return;
      const to = yield* askNumber('Nowy kąt w stopniach', { base: c, angle: true, preview: (n) => ghost(list, rotation(n - from, c)) });
      angle = typeof to === 'number' ? to - from : null;
    }
    if (typeof angle === 'number') apply(ctx, list, rotation(angle, c), keep);
    return;
  }
}

function* scale(ctx: CommandContext): Script {
  const list = yield* askObjects(ctx);
  if (!list.length) return;
  const c = yield* needPoint('Punkt bazowy skalowania');
  const box = list.map((e) => boundsOf(e, ctx.doc));
  const size = Math.max(...box.map((b) => Math.max(Math.abs(b.maxX - c.x), Math.abs(b.minX - c.x), Math.abs(b.maxY - c.y), Math.abs(b.minY - c.y))), 1e-9);
  // Kursor w odległości równej zasięgowi obiektów odpowiada skali 1.
  const p = yield* askPoint('Współczynnik skali', {
    base: c, preview: (q) => ghost(list, scaling(Math.max(dist(c, q) / size, 1e-6), undefined, c)),
    keywords: [{ key: 'P', label: 'Podaj liczbę' }, { key: 'O', label: 'Odniesienie' }],
  });
  let k: number | null = null;
  if (p === 'P') { const n = yield* askNumber('Współczynnik', { positive: true }); k = typeof n === 'number' ? n : null; }
  else if (p === 'O') {
    const from = yield* askNumber('Długość odniesienia', { base: c, positive: true });
    const to = typeof from === 'number' ? yield* askNumber('Nowa długość', { base: c, positive: true }) : null;
    if (typeof from === 'number' && typeof to === 'number') k = to / from;
  } else if (p && typeof p !== 'string') k = dist(c, p) / size;
  if (k && k > 0) apply(ctx, list, scaling(k, k, c), false);
}

function* mirror(ctx: CommandContext): Script {
  const list = yield* askObjects(ctx);
  if (!list.length) return;
  const a = yield* needPoint('Pierwszy punkt osi');
  const b = yield* needPoint('Drugi punkt osi', { base: a, preview: (q) => (dist(a, q) > 0 ? [...ghost(list, mirroring(a, q)), { type: 'line', a, b: q }] : []) });
  if (dist(a, b) === 0) return;
  const s = yield { kind: 'text', prompt: 'Usunąć oryginał?', def: 'N', keywords: [{ key: 'T', label: 'Tak' }, { key: 'N', label: 'Nie' }] };
  apply(ctx, list, mirroring(a, b), !(s.t === 'key' && s.key === 'T'));
}

function apply(ctx: CommandContext, list: readonly Entity[], m: Mat, keep: boolean): void {
  if (keep) copyEntities(ctx.tx, list, m); else for (const e of list) ctx.tx.replace(transform(e, m));
}

function* trimCmd(ctx: CommandContext): Script {
  const { doc, tx } = ctx;
  const cut = (e: Entity, p: Vec) => (isTrimmable(e) ? trim(e, p, edgesNear(doc, e)) : null);
  for (;;) {
    const hit = yield* askEntity('Wskaż fragment do ucięcia (Enter kończy)', {
      accept: (e) => isTrimmable(e) && doc.isEditable(e),
      hint: (e, p) => { const r = cut(e, p)?.removed; return r ? [r] : []; },
    });
    if (!hit || typeof hit === 'string') return;
    const r = cut(hit.e, hit.p);
    if (!r) { ctx.print('Ten obiekt nie przecina się z innymi w tym miejscu'); continue; }
    tx.erase(hit.e.id);
    tx.addMany(r.keep);
  }
}

function* extendCmd(ctx: CommandContext): Script {
  const { doc, tx } = ctx;
  const grow = (e: Entity, p: Vec) => (isTrimmable(e) ? extend(e, p, edgesNear(doc, e, true)) : null);
  for (;;) {
    const hit = yield* askEntity('Wskaż koniec do wydłużenia (Enter kończy)', {
      accept: (e) => isTrimmable(e) && doc.isEditable(e),
      ...(doc.entities.size < 5000 && { hint: (e: Entity, p: Vec) => { const r = grow(e, p); return r ? [strip(r)] : []; } }),
    });
    if (!hit || typeof hit === 'string') return;
    const r = grow(hit.e, hit.p);
    if (r) tx.replace(r); else ctx.print('Na przedłużeniu nie ma krawędzi');
  }
}

function* offsetCmd(ctx: CommandContext): Script {
  const { vars } = ctx;
  const d = yield* askNumber('Odległość', { positive: true, keywords: [{ key: 'P', label: 'Przez punkt' }], ...(vars['offset'] !== undefined && { def: vars['offset'] as number }) });
  if (d === null) return;
  const by = typeof d === 'number' ? d : null;
  if (by !== null) vars['offset'] = by;
  for (;;) {
    const hit = yield* askEntity('Wskaż obiekt do odsunięcia (Enter kończy)', { accept: isTrimmable });
    if (!hit || typeof hit === 'string') return;
    const p = yield* askPoint(by === null ? 'Punkt przejścia' : 'Wskaż stronę', { noSnap: by !== null, preview: (q) => offset(hit.e, by, q) });
    if (!p || typeof p === 'string') return;
    const out = offset(hit.e, by, p);
    if (out.length) for (const o of out) ctx.tx.add(o); else ctx.print('Przy tej odległości nic nie zostaje');
  }
}

function cornerCmd(mode: 'fillet' | 'chamfer') {
  const key = mode === 'fillet' ? 'filletR' : 'chamferD';
  const what = mode === 'fillet' ? 'Promień' : 'Długość fazy';
  return function* (ctx: CommandContext): Script {
    const { doc, tx, vars } = ctx;
    const size = () => (vars[key] as number) ?? 0;
    const accept = (e: Entity) => (e.type === 'line' || e.type === 'polyline') && doc.isEditable(e);
    for (;;) {
      const first = yield* askEntity(`Pierwszy bok (${what.toLowerCase()}: ${formatNumber(size(), 3)})`, {
        accept: (e) => accept(e) || e.type === 'solid', keywords: [mode === 'fillet' ? { key: 'R', label: 'Promień' } : { key: 'D', label: 'Długość' }, { key: 'P', label: 'Cała polilinia' }],
      });
      if (first === null) return;
      if (first === 'R' || first === 'D') {
        const n = yield* askNumber(what, { def: size() });
        if (typeof n === 'number' && n >= 0) vars[key] = n;
        continue;
      }
      if (first === 'P') {
        const hit = yield* askEntity('Wskaż polilinię', { accept: (e) => e.type === 'polyline' && doc.isEditable(e) });
        if (hit && typeof hit !== 'string' && hit.e.type === 'polyline') {
          const r = roundPath(hit.e, size(), mode);
          if (r.done) tx.replace({ ...hit.e, ...r.path });
          ctx.print(`Zmienione narożniki: ${r.done}`);
        }
        return;
      }
      if (typeof first === 'string') continue;
      if (first.e.type === 'solid') { ctx.print(`Krawędzie bryły ${mode === 'fillet' ? 'zaokrągla komenda FE' : 'fazuje komenda CE'}`); return; }
      const second = yield* askEntity('Drugi bok', { accept });
      if (!second || typeof second === 'string') return;
      const [a, b] = [first.e, second.e];
      if (a.type === 'polyline' && a.id === b.id) {
        const i = sharedVertex(a, first.p, second.p);
        const r = i === null ? null : roundPath(a, size(), mode, i);
        if (r?.done) { tx.replace({ ...a, ...r.path }); return; }
        ctx.print(i === null ? 'Wskaż dwa sąsiednie boki' : `${what} nie mieści się w tym narożniku`);
        continue;
      }
      if (a.type !== 'line' || b.type !== 'line' || a.id === b.id) { ctx.print('Wskaż dwie linie albo dwa boki tej samej polilinii'); continue; }
      const r = mode === 'fillet' ? filletLines(a, first.p, b, second.p, size()) : chamferLines(a, first.p, b, second.p, size(), size());
      if (typeof r === 'string') { ctx.print(r); continue; }
      tx.replace(r.a); tx.replace(r.b);
      if (r.join) tx.add(r.join);
      return;
    }
  };
}

function* array(ctx: CommandContext): Script {
  const list = yield* askObjects(ctx);
  if (!list.length) return;
  const mode = yield { kind: 'text', prompt: 'Rodzaj szyku', def: 'P', keywords: [{ key: 'P', label: 'Prostokątny' }, { key: 'K', label: 'Kołowy' }] };
  if (mode.t === 'key' && mode.key === 'K') {
    const c = yield* needPoint('Środek szyku');
    const n = yield* askNumber('Liczba elementów razem z oryginałem', { def: 6, positive: true });
    if (typeof n !== 'number') return;
    const count = Math.min(5000, Math.round(n));
    const fill = yield* askNumber('Kąt wypełnienia w stopniach', { def: TAU, angle: true });
    if (typeof fill !== 'number' || count < 2) return;
    const step = Math.abs(Math.abs(fill) - TAU) < 1e-9 ? fill / count : fill / (count - 1);
    for (let i = 1; i < count; i++) apply(ctx, list, rotation(step * i, c), true);
    return;
  }
  const cols = yield* askNumber('Liczba kolumn', { def: 3, positive: true });
  const rows = yield* askNumber('Liczba wierszy', { def: 2, positive: true });
  const dx = yield* askNumber('Odstęp kolumn', { def: 10 });
  const dy = yield* askNumber('Odstęp wierszy', { def: 10 });
  if (![cols, rows, dx, dy].every((n) => typeof n === 'number')) return;
  const [c, r] = [Math.round(cols as number), Math.round(rows as number)];
  if (c * r * list.length > 200000) { ctx.print('Szyk miałby ponad 200 000 obiektów'); return; }
  for (let i = 0; i < c; i++) for (let j = 0; j < r; j++) if (i || j) apply(ctx, list, translation(v(i * (dx as number), j * (dy as number))), true);
}

function* explodeCmd(ctx: CommandContext): Script {
  const list = yield* askObjects(ctx);
  let n = 0;
  for (const e of list) {
    const parts = explode(e, ctx.doc);
    if (!parts) continue;
    ctx.tx.erase(e.id);
    const made = ctx.tx.addMany(parts);
    // Kreskowania z bloku wiążą się z obiektami, które powstały razem z nimi.
    const def = e.type === 'insert' ? ctx.doc.blocks.get(e.block)!.entities : [];
    relink(ctx.tx, made, new Map(def.length === made.length ? def.map((c, i) => [c.id, made[i]!.id]) : []));
    n++;
  }
  if (list.length) ctx.print(n ? `Rozbito: ${n}` : 'Tych obiektów nie da się rozbić');
}

function* joinCmd(ctx: CommandContext): Script {
  const list = yield* askObjects(ctx);
  const out = join(list);
  for (const g of out) { g.used.forEach((e) => ctx.tx.erase(e.id)); ctx.tx.add(g.draft); }
  if (list.length) ctx.print(out.length ? `Powstało polilinii: ${out.length}` : 'Zaznaczone obiekty nie stykają się końcami');
}

// ── Bloki ───────────────────────────────────────────────────────────────────

function* block(ctx: CommandContext): Script {
  const { doc, tx } = ctx;
  const name = (yield* askText('Nazwa bloku'))?.trim();
  if (!name) return;
  if (/[<>/\\":;?*|=`,]/.test(name)) { ctx.print('Nazwa zawiera niedozwolony znak'); return; }
  if (doc.blocks.has(name)) { ctx.print(`Blok „${name}” już istnieje`); return; }
  const list = (yield* askObjects(ctx)).filter((e) => e.type !== 'viewport' && e.type !== 'view' && e.type !== 'holes');
  if (!list.length) return;
  const base = yield* needPoint('Punkt bazowy bloku');
  tx.setBlock({ name, base, entities: list });
  for (const e of list) tx.erase(e.id);
  tx.add({ type: 'insert', block: name, p: base, sx: 1, sy: 1, rot: 0 });
  ctx.print(`Blok „${name}” ma ${list.length} obiektów`);
}

function* insert(ctx: CommandContext): Script {
  const { doc, vars } = ctx;
  const names = [...doc.blocks.keys()].filter((n) => !n.startsWith('*') && insertable(doc, n));
  if (!names.length) { ctx.print(doc.session ? 'Nie ma innych bloków do wstawienia' : 'Rysunek nie ma bloków. Utwórz blok komendą BLOCK'); return; }
  let name = (vars['block'] as string) ?? '';
  if (!doc.blocks.has(name) || !vars['blockFixed']) {
    const def = doc.blocks.has(name) ? name : names[0]!;
    const a = yield { kind: 'text', prompt: 'Nazwa bloku', def, keywords: names.slice(0, 12).map((n) => ({ key: n, label: n })) };
    name = a.t === 'key' ? a.key : a.t === 'text' ? a.s.trim() : def;
  }
  delete vars['blockFixed'];
  if (!doc.blocks.has(name)) { ctx.print(`Nie ma bloku „${name}”`); return; }
  if (!insertable(doc, name)) { ctx.print(`Blok „${doc.session!.block}” nie może zawierać sam siebie`); return; }
  vars['block'] = name;
  let k = 1;
  let rot = 0;
  const make = (p: Vec): Draft => ({ type: 'insert', block: name, p, sx: k, sy: k, rot });
  for (;;) {
    const p = yield* askPoint('Punkt wstawienia (Enter kończy)', { preview: (q) => [make(q)], keywords: [{ key: 'S', label: 'Skala' }, { key: 'O', label: 'Obrót' }] });
    if (p === 'S') { const n = yield* askNumber('Skala', { def: k, positive: true }); if (typeof n === 'number') k = n; continue; }
    if (p === 'O') { const n = yield* askNumber('Obrót w stopniach', { def: rot, angle: true }); if (typeof n === 'number') rot = n; continue; }
    if (!p || typeof p === 'string') return;
    ctx.tx.add(make(p));
  }
}

function* blockEdit(ctx: CommandContext): Script {
  const { doc, tx, vars, view } = ctx;
  const named = vars['editBlock'] as string | undefined;
  delete vars['editBlock'];
  if (doc.session) { ctx.print(`Trwa edycja bloku „${doc.session.block}”. Zakończ ją komendą BCLOSE`); return; }
  let target: Entity | null = null;
  if (named === undefined) {
    const chosen = ctx.selection.entities;
    if (chosen.length === 1 && chosen[0]!.type === 'insert') [target] = chosen as [Entity];
    else {
      const hit = yield* askEntity('Wskaż blok do edycji', { accept: (e) => e.type === 'insert' });
      if (!hit || typeof hit === 'string') return;
      target = hit.e;
    }
    if (!doc.isEditable(target)) { ctx.print('Ten blok leży na zablokowanej warstwie'); return; }
  }
  const insert = target?.type === 'insert' ? target : null;
  const name = insert?.block ?? named!;
  if (!doc.blocks.has(name)) { ctx.print(`Nie ma bloku „${name}”`); return; }
  ctx.selection.clear();
  beginBlockEdit(doc, tx, name, insert);
  if (insert && isStretched(insert)) ctx.print('To wstawienie jest rozciągnięte. Na czas edycji pokazuję blok bez zniekształcenia');
  ctx.print(`Edytujesz blok „${name}”. Zapisz go lub odrzuć zmiany przyciskami nad rysunkiem albo komendą BCLOSE`);

  // Mały albo leżący poza widokiem blok trudno edytować, więc przybliżamy go.
  const boxes = [...doc.entities.values()].filter((e) => doc.inScope(e)).map((e) => boundsOf(e, doc));
  if (!boxes.length) return;
  const all = boxes.reduce(union);
  const size = Math.max(all.maxX - all.minX, all.maxY - all.minY) * view.scale;
  if (size < Math.min(view.width, view.height) * 0.25 || !containsBox(view.box(), all)) view.fit(all, 0.3);
  ctx.redraw();
}

function* blockClose(ctx: CommandContext): Script {
  const { doc, tx } = ctx;
  if (!doc.session) { ctx.print('Żaden blok nie jest edytowany'); return; }
  const { block } = doc.session;
  const a = yield { kind: 'text', prompt: `Zapisać zmiany w bloku „${block}”?`, def: 'Z', keywords: [{ key: 'Z', label: 'Zapisz' }, { key: 'O', label: 'Odrzuć' }] };
  const save = !(a.t === 'key' && a.key === 'O');
  const problem = save ? blockProblem(doc) : null;
  if (problem) { ctx.print(problem); return; }
  endBlockEdit(doc, tx, save);
  ctx.print(save ? `Zapisano blok „${block}”` : `Odrzucono zmiany w bloku „${block}”`);
}

/** Schowek wewnętrzny: obiekty i punkt odniesienia. */
let clipboard: { items: Entity[]; base: Vec } | null = null;

export function copyToClipboard(ctx: Pick<CommandContext, 'doc' | 'selection'>): number {
  const list = ctx.selection.entities;
  if (!list.length) return 0;
  const boxes = list.map((e) => boundsOf(e, ctx.doc));
  clipboard = { items: list, base: v(Math.min(...boxes.map((b) => b.minX)), Math.min(...boxes.map((b) => b.minY))) };
  return list.length;
}

function* paste(ctx: CommandContext): Script {
  if (!clipboard) { ctx.print('Schowek jest pusty'); return; }
  const { items, base } = clipboard;
  const p = yield* askPoint('Punkt wklejenia', { preview: (q) => ghost(items, translation(sub(q, base))) });
  if (!p || typeof p === 'string') return;
  const fits = items.filter((e) => (e.type === 'insert' ? insertable(ctx.doc, e.block) : (e.type !== 'viewport' && e.type !== 'view' && e.type !== 'holes') || ctx.doc.layout));
  const made = copyEntities(ctx.tx, fits, translation(sub(p, base)));
  ctx.selection.replace(made.map((e) => e.id));
}

// ── Pomiary i widok ─────────────────────────────────────────────────────────

function* distance(ctx: CommandContext): Script {
  const a = yield* needPoint('Pierwszy punkt');
  const b = yield* needPoint('Drugi punkt', { base: a, preview: (q) => [{ type: 'line', a, b: q }] });
  const d = sub(b, a);
  const f = (n: number) => formatNumber(n, 4);
  ctx.print(`Odległość ${ctx.doc.layout ? 'na papierze ' : ''}${f(dist(a, b))} ${ctx.doc.settings.units}, ΔX ${f(d.x)}, ΔY ${f(d.y)}, kąt ${f((angleOf(d) * 180) / Math.PI)}°`);
}

function* area(ctx: CommandContext): Script {
  const list = yield* askObjects(ctx, 'Wybierz obiekty do zmierzenia i naciśnij Enter');
  let length = 0;
  let total = 0;
  let closed = 0;
  for (const e of list) {
    const m = measure(e, ctx.doc);
    if (!m) continue;
    length += m.length;
    if (m.area !== null) { total += m.area; closed++; }
  }
  const { units } = ctx.doc.settings;
  if (list.length) ctx.print(`Długość ${formatNumber(length, 3)} ${units}` + (closed ? `, pole ${formatNumber(total, 3)} ${units}² (${formatNumber((total * UNIT_MM[units] ** 2) / 1e6, 4)} m²)` : ', brak zamkniętych konturów'));
}

function* zoom(ctx: CommandContext): Script {
  const { view, doc } = ctx;
  const fit = () => {
    const b = doc.extents();
    if (b) view.fit(b); else { view.center = v(0, 0); view.scale = 2; }
    ctx.redraw();
  };
  const p = yield* askPoint('Pierwszy narożnik okna', {
    noSnap: true, def: 'Zakres',
    keywords: [{ key: 'E', label: 'Zakres' }, { key: 'P', label: 'Poprzedni' }, { key: 'O', label: 'Zaznaczone' }],
  });
  if (p === null || p === 'E') { fit(); return; }
  if (p === 'P') { if (view.previous()) ctx.redraw(); return; }
  if (p === 'O') {
    const boxes = ctx.selection.entities.map((e) => boundsOf(e, doc));
    if (boxes.length) view.fit({ minX: Math.min(...boxes.map((b) => b.minX)), minY: Math.min(...boxes.map((b) => b.minY)), maxX: Math.max(...boxes.map((b) => b.maxX)), maxY: Math.max(...boxes.map((b) => b.maxY)) }, 0.15);
    ctx.redraw();
    return;
  }
  if (typeof p === 'string') return;
  const q = yield* needPoint('Przeciwny narożnik', { noSnap: true, box: p, preview: (r) => [{ type: 'polyline', closed: true, pts: [p, v(r.x, p.y), r, v(p.x, r.y)] }] });
  if (p.x !== q.x && p.y !== q.y) {
    view.fit({ minX: Math.min(p.x, q.x), minY: Math.min(p.y, q.y), maxX: Math.max(p.x, q.x), maxY: Math.max(p.y, q.y) }, 0);
    ctx.redraw();
  }
}

const act = (fn: (ctx: CommandContext) => void) => function* (ctx: CommandContext): Script { fn(ctx); };
const ui = (action: string) => act((ctx) => ctx.ui(action));

export const MODIFY: readonly CommandDef[] = [
  { name: 'MOVE', label: 'Przesuń', aliases: ['M', 'PRZESUN', 'PRZESUŃ'], run: move },
  { name: 'COPY', label: 'Kopiuj', aliases: ['CO', 'CP', 'KOPIUJ'], run: copy, keepOnCancel: true },
  { name: 'ROTATE', label: 'Obróć', aliases: ['RO', 'OBROC', 'OBRÓĆ'], run: rotate },
  { name: 'SCALE', label: 'Skaluj', aliases: ['SC', 'SKALUJ'], run: scale },
  { name: 'MIRROR', label: 'Lustro', aliases: ['MI', 'LUSTRO'], run: mirror },
  { name: 'TRIM', label: 'Utnij', aliases: ['TR', 'UTNIJ'], run: trimCmd, keepOnCancel: true },
  { name: 'EXTEND', label: 'Wydłuż', aliases: ['EX', 'WYDLUZ', 'WYDŁUŻ'], run: extendCmd, keepOnCancel: true },
  { name: 'OFFSET', label: 'Odsuń', aliases: ['O', 'ODSUN', 'ODSUŃ'], run: offsetCmd, keepOnCancel: true },
  { name: 'FILLET', label: 'Zaokrąglij', aliases: ['F', 'ZAOKRAGLIJ', 'ZAOKRĄGLIJ'], run: cornerCmd('fillet') },
  { name: 'CHAMFER', label: 'Fazuj', aliases: ['CHA', 'FAZUJ'], run: cornerCmd('chamfer') },
  { name: 'ARRAY', label: 'Szyk', aliases: ['AR', 'SZYK'], run: array },
  { name: 'JOIN', label: 'Połącz', aliases: ['J', 'POLACZ', 'POŁĄCZ'], run: joinCmd },
  { name: 'EXPLODE', label: 'Rozbij', aliases: ['X', 'ROZBIJ'], run: explodeCmd },
  { name: 'ERASE', label: 'Usuń', aliases: ['E', 'DEL', 'USUN', 'USUŃ'], run: erase },
  { name: 'BLOCK', label: 'Utwórz blok', aliases: ['B', 'BLOK'], run: block },
  { name: 'INSERT', label: 'Wstaw blok', aliases: ['I', 'WSTAW'], run: insert, keepOnCancel: true },
  { name: 'BEDIT', label: 'Edytuj blok', aliases: ['BE', 'REFEDIT', 'EDYTUJBLOK'], run: blockEdit },
  { name: 'BCLOSE', label: 'Zakończ edycję bloku', aliases: ['BC', 'REFCLOSE'], run: blockClose },
  { name: 'PASTECLIP', label: 'Wklej', aliases: ['WKLEJ'], run: paste },
];

export const VIEW: readonly CommandDef[] = [
  { name: 'ZOOM', label: 'Powiększenie', aliases: ['Z'], run: zoom, bare: true, transparent: true },
  { name: 'DIST', label: 'Zmierz odległość', aliases: ['DI', 'ODLEGLOSC'], run: distance, bare: true, transparent: true },
  { name: 'AREA', label: 'Pole i długość', aliases: ['AA', 'POLE'], run: area, bare: true },
  {
    name: 'UNDO', label: 'Cofnij', aliases: ['U', 'COFNIJ'], bare: true,
    run: act((ctx) => { const n = ctx.doc.undo(); ctx.print(n ? `Cofnięto: ${n}` : 'Nie ma czego cofać'); }),
  },
  {
    name: 'REDO', label: 'Ponów', aliases: ['PONOW', 'PONÓW'], bare: true,
    run: act((ctx) => { const n = ctx.doc.redo(); ctx.print(n ? `Ponowiono: ${n}` : 'Nie ma czego ponawiać'); }),
  },
  { name: 'NEW', label: 'Nowy rysunek', aliases: ['NOWY'], run: ui('new'), bare: true },
  { name: 'OPEN', label: 'Otwórz plik', aliases: ['OTWORZ', 'OTWÓRZ'], run: ui('open'), bare: true },
  { name: 'SAVE', label: 'Zapisz plik', aliases: ['QSAVE', 'ZAPISZ'], run: ui('save'), bare: true },
  { name: 'DXFOUT', label: 'Eksport DXF', aliases: ['DXF', 'EXPORT'], run: ui('dxf'), bare: true },
  { name: 'PLOT', label: 'Wydruk PDF', aliases: ['PRINT', 'PDF', 'DRUKUJ'], run: ui('plot'), bare: true },
  { name: 'LAYOUT', label: 'Nowy arkusz', aliases: ['LO', 'ARKUSZ'], run: ui('sheet'), bare: true },
  { name: 'LAYER', label: 'Warstwy', aliases: ['LA', 'WARSTWA'], run: ui('layers'), bare: true },
  { name: 'HELP', label: 'Lista komend', aliases: ['?', 'POMOC'], run: ui('help'), bare: true },
];
