import { COMMANDS } from './commands';
import { copyToClipboard } from './commands/modify';
import { SCALES, addLayout, duplicateLayout, paperName, scaleLabel } from './document/layout';
import { holeCells } from './document/holeTable';
import { partsCsv } from './document/parts';
import { type LeaderEnt, MODEL, type PartsEnt, type Picture, type SolidEnt } from './document/types';
import { DRAW } from './commands/draw';
import { MODIFY, VIEW } from './commands/modify';
import { blockProblem, endBlockEdit } from './document/blockEdit';
import { Drawing } from './document/document';
import { emptyDrawing, sampleDrawing } from './document/sample';
import { type DrawingData, EXTENSION, parse, save, snapshot } from './io/native';
import { readDxf } from './io/dxfRead';
import { writeStl } from './io/stl';
import { SOLIDS, SPACE } from './commands/solids';
import { placedSolids } from './document/space';
import { UNIT_MM } from './document/types';
import { kernelReady, solve } from './kernel/client';
import { SpaceView } from './ui/view3d';
import { VIEWS } from './commands/views';
import { addViewSheet } from './document/viewSet';
import { ViewUpdater } from './interaction/viewUpdater';
import { dxfPackage } from './io/dxfWrite';
import { unzip, zip } from './io/zip';
import { IMAGES, holdPictures } from './commands/images';
import { LEADERS } from './commands/leaders';
import { TOLERANCES } from './commands/tolerance';
import { GTOL, holdFrame } from './commands/gtol';
import { moveFeature } from './document/features';
import { HOLE_EDITS, holdChange, holeList, takePending, targetHole } from './commands/holeEdit';
import { profilesOf } from './commands/solids';
import { HOLES, holdHole } from './commands/holes';
import { openHole } from './ui/holeDialog';
import { openPocket } from './ui/pocketDialog';
import { type PocketPlan, holdPocket } from './commands/pockets';
import { boltPair, holdBolts } from './commands/bolts';
import { holdLid, lidTarget } from './commands/lid';
import { boltsNow, lidNow, lidPair } from './commands/lidFit';
import { ribLines } from './commands/ribs';
import { roundMouth } from './document/hollow';
import { openBolt } from './ui/boltDialog';
import { openLid } from './ui/lidDialog';
import type { HoleSpec } from './kernel/protocol';
import { isFrame } from './document/gtol';
import { openFrame } from './ui/gtolDialog';
import { PARTS } from './commands/parts';
import { UNDERLAYS, holdUnderlay } from './commands/underlay';
import { baseName, fillPictures, missingPictures, swapPicture, withPictures } from './document/pictures';
import { DEG, type Vec } from './geometry/vec';
import { CommandManager, Selection } from './interaction/command';
import { SNAPS, type SnapKind } from './interaction/snap';
import { View } from './interaction/view';
import { formatNumber } from './document/dimension';
import { CanvasView, type Modes } from './ui/canvas';
import { CommandLine } from './ui/commandLine';
import { $, h, icon } from './ui/dom';
import { fetchDraft, keepDraft } from './ui/draft';
import { saveFile } from './ui/files';
import { type PictureSource, readPicture } from './ui/pictures';
import { ICONS } from './ui/icons';
import { Panel } from './ui/panel';
import { openParts } from './ui/partsDialog';
import { choosePdf } from './ui/pdfDialog';
import { openPlot, openSheetPlot, today } from './ui/plotDialog';

const AUTOSAVE = 'cad-lite:autosave';
const PREFS = 'cad-lite:prefs';
/** Kopia robocza i ustawienia sprzed zmiany nazwy programu przechodzą pod nowe klucze. */
const recall = (key: string): string | null => localStorage.getItem(key) ?? localStorage.getItem(key.replace('cad-lite', 'kreska'));

const doc = new Drawing();
const view = new View();
const selection = new Selection(doc);
const fileName = $<HTMLInputElement>('file-name');
let savedAt = 0;

const cad = new CommandManager({
  doc, view, selection,
  print: (m) => line.print(m),
  redraw: () => canvas.redraw(),
  ui: (a) => actions[a]?.(),
  starting: () => canvas.endAdjust(true),
  changed: () => changed(),
  solve,
  failed: (m) => toast(m),
}, COMMANDS);

const modes: Modes = {
  grid: true, snapGrid: false, ortho: false, polar: true, osnap: true, weights: true, polarStep: 45 * DEG,
  snaps: new Set<SnapKind>(['end', 'mid', 'int', 'cen', 'qua', 'per', 'tan', 'nod']),
};
loadPrefs();

const line = new CommandLine(cad, () => (space.visible ? space.cursor : canvas.cursor), () => escape());
const canvas = new CanvasView(doc, view, selection, cad, modes);
const views = new ViewUpdater(doc, (job) => {
  const task = solve(job);
  if (!kernelReady()) { toast(LOADING); void task.done.finally(() => { if ($('toast').textContent === LOADING) $('toast').hidden = true; }).catch(() => {}); }
  return task;
}, (m) => { line.print(m); toast(m); }, () => !cad.active && !canvas.busy);
const space = new SpaceView(doc, selection, cad, modes, () => canvas.modelTheme, (m) => toast(m));
canvas.onTheme = () => space.refresh();
const panel = new Panel(doc, view, selection, cad, (m) => toast(m), {
  settle: () => canvas.endAdjust(true),
  adjust: (id) => canvas.beginAdjust(id),
  fit,
  plot: () => void actions['plot']!(),
  removeSheet, copySheet, editParts, editFrame,
  saveHoles: (e) => void saveFile(`${title()} - otwory.csv`, partsCsv(holeCells(e, doc.settings))).then(toast),
  pickPicture: (e) => { swap = e.picture; $('image-input').click(); },
});

const LOADING = 'Wczytuję silnik 3D. Za pierwszym razem to ok. 7 MB';
let loading = false;
let previous: string | null = null;
function changed(): void {
  line.update();
  canvas.retrack();
  space.retrack();
  const name = cad.active?.name ?? null;
  const waiting = cad.ask?.kind === 'wait';
  if (waiting && !kernelReady()) { toast(LOADING); loading = true; } else if (!waiting && loading) { loading = false; $('toast').hidden = true; }
  // Zakończona komenda edycyjna zwalnia zaznaczenie, żeby następna nie zaczęła działać na starych obiektach.
  if (previous && !name && [...MODIFY, ...SOLIDS].some((c) => c.name === previous) && previous !== 'PASTECLIP') selection.clear();
  previous = name;
  // Rozsunięcie rzutów mogło czekać na koniec komendy.
  if (!name) views.queue();
  for (const b of document.querySelectorAll<HTMLElement>('#tools button')) b.setAttribute('aria-pressed', String(b.dataset['cmd'] === name));
  updateUndo();
}

function escape(): void {
  if (canvas.escape()) return;
  if (cad.active) cad.cancel(); else selection.clear();
}

let toastTimer = 0;
function toast(m: string): void {
  const t = $('toast');
  t.textContent = m;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => { t.hidden = true; }, 5000);
}

/** Chromium po zamknięciu okna kliknięciem oddaje fokus linii komend, ale nie przyjmuje w niej liter, dopóki pole nie dostanie go od nowa. */
for (const box of document.querySelectorAll('dialog')) box.addEventListener('close', () => {
  const el = document.activeElement;
  if (el instanceof HTMLInputElement) { el.blur(); el.focus({ preventScroll: true }); }
});

// ── Pliki ───────────────────────────────────────────────────────────────────

const title = (): string => fileName.value.trim().replace(/[\\/:*?"<>|]/g, '-') || 'rysunek';

function show(data: DrawingData, name: string): void {
  cad.cancel();
  places.clear();
  selection.clear();
  doc.load(data);
  fileName.value = name;
  savedAt = doc.revision;
  fit();
  space.reset();
}

function fit(): void {
  if (space.visible) space.fit();
  const b = doc.extents();
  if (b) view.fit(b, doc.layout ? 0.04 : undefined); else { view.center = { x: 210, y: 148 }; view.scale = Math.min(view.width / 420, view.height / 297) * 0.9; }
  canvas.redraw();
}

const DRAWINGS = /\.(cadlite|kreska|json|dxf|dwg|step|stp|zip)$/i;

async function readPictures(files: readonly PictureSource[]): Promise<Picture[]> {
  const out: Picture[] = [];
  const failed: string[] = [];
  for (const f of files) try { out.push(await readPicture(f)); } catch (e) { failed.push(e instanceof Error ? e.message : f.name); }
  for (const m of failed) line.print(m);
  if (failed.length) toast(failed.length === 1 ? failed[0]! : `Nie wczytano obrazów: ${failed.length}. Szczegóły są w historii komend`);
  return out;
}
const sources = (files: readonly File[]): Promise<PictureSource[]> => Promise.all(files.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) })));

/** Wybrane, upuszczone albo wklejone obrazy: najpierw uzupełniają brakujące pliki, a reszta czeka na wskazanie miejsca. */
async function addPictures(all: readonly File[]): Promise<void> {
  const pdf = all.find((f) => PDF.test(f.name));
  if (pdf) { await addPdf(pdf); return; }
  const files = all;
  const found = await readPictures(await sources(files));
  if (!found.length) return;
  if (cad.active) cad.cancel();
  if (space.visible) toggleSpace();
  const used = missingPictures(doc).length ? doc.transact('Pliki obrazów', (tx) => fillPictures(doc, tx, found)) : [];
  if (used.length) toast(`Uzupełniono obrazy: ${used.length}`);
  const rest = found.filter((p) => !used.includes(p));
  if (!rest.length) return;
  holdPictures(rest);
  cad.run('IMAGE');
}

const PDF = /\.pdf$/i;
/** Okno wyboru strony i skali, a potem wskazanie miejsca na rysunku. */
async function addPdf(file: File): Promise<void> {
  if (cad.active) cad.cancel();
  if (space.visible) toggleSpace();
  const u = await choosePdf({ name: baseName(file.name), data: new Uint8Array(await file.arrayBuffer()) }, doc, (m) => { line.print(m); toast(m); });
  if (!u) return;
  holdUnderlay(u);
  cad.run('PDFATTACH');
}
$<HTMLInputElement>('pdf-input').addEventListener('change', (e) => {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  input.value = '';
  if (f) void addPdf(f);
});

/** Obraz, który użytkownik chce zastąpić innym plikiem. */
let swap: Picture | null = null;
$<HTMLInputElement>('image-input').addEventListener('cancel', () => { swap = null; });
$<HTMLInputElement>('image-input').addEventListener('change', async (e) => {
  const input = e.target as HTMLInputElement;
  const files = [...(input.files ?? [])];
  const old = swap;
  swap = null;
  input.value = '';
  if (!old) { await addPictures(files); return; }
  const [next, ...more] = await readPictures(await sources(files));
  if (next) doc.transact('Zmiana obrazu', (tx) => { swapPicture(doc, tx, old, next); fillPictures(doc, tx, more); });
});

/** Rozdziela pliki: rysunek otwiera się razem z obrazami, a same obrazy trafiają do otwartego rysunku. */
function take(list: Iterable<File>): void {
  const files = [...list];
  const drawing = files.find((f) => DRAWINGS.test(f.name));
  if (drawing) guard(() => void open(drawing, files.filter((f) => !DRAWINGS.test(f.name))));
  else if (files.length) void addPictures(files);
}

/** Paczka z DXF i obrazami albo pojedynczy plik spakowany przy zapisie. */
async function openZip(file: File): Promise<{ file: File; pictures: File[] }> {
  const list = (await unzip(new Uint8Array(await file.arrayBuffer()))).map((e) => new File([e.data as BlobPart], baseName(e.name)));
  const main = [/\.(cadlite|kreska)(\.json)?$/i, /\.dxf$/i, /\.(step|stp)$/i, /\.json$/i].map((r) => list.find((f) => r.test(f.name))).find(Boolean);
  if (!main) throw new Error('W archiwum nie ma rysunku');
  return { file: main, pictures: list.filter((f) => /\.(png|jpe?g|webp|gif|bmp|svg|avif)$/i.test(f.name)) };
}

async function open(file: File, pictures: readonly File[] = []): Promise<void> {
  try {
    if (/\.zip$/i.test(file.name)) { const z = await openZip(file); await open(z.file, [...z.pictures, ...pictures]); return; }
    const found = pictures.length ? await readPictures(await sources(pictures)) : [];
    const name = file.name.replace(/(\.(cadlite|kreska|json|dxf|step|stp))+$/i, '');
    if (/\.(step|stp)$/i.test(file.name)) { await openStep(await file.text(), name); return; }
    if (/\.dxf$/i.test(file.name)) {
      const data = withPictures(readDxf(await file.arrayBuffer()), found);
      show(data, name);
      data.notes.forEach((n) => line.print(n));
      toast(`Wczytano ${data.entities.length} obiektów${data.notes.length ? '. Uwagi są w historii komend' : ''}`);
    } else if (/\.dwg$/i.test(file.name)) throw new Error('DWG nie jest obsługiwany. Zapisz plik w swoim programie jako DXF');
    else { show(withPictures(parse(await file.text()), found), name); toast('Wczytano rysunek'); }
    const missing = missingPictures(doc);
    if (missing.length) { const m = `Brakuje obrazów: ${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ` i ${missing.length - 3} innych` : ''}. Upuść te pliki na rysunek`; line.print(m); toast(m); }
  } catch (e) {
    toast(e instanceof Error ? e.message : 'Nie udało się wczytać pliku');
  }
}

/** STEP otwiera się jako nowy rysunek w milimetrach, od razu w widoku 3D. */
async function openStep(text: string, name: string): Promise<void> {
  if (!kernelReady()) toast(LOADING);
  const { shapes = [], places = [], damaged } = await solve({ op: 'stepIn', text, fromMm: 1 }).done;
  emptyDrawing(doc);
  doc.transact('STEP', (tx) => { for (const { shape, m } of places) tx.add({ type: 'solid', shape: shapes[shape]!, m }); });
  show({ ...snapshot(doc) }, name);
  if (space.open()) spaceButton.setAttribute('aria-pressed', 'true');
  space.fit();
  const holes = places.flatMap(({ shape, m }) => (shapes[shape]!.features ?? []).map((f) => moveFeature(f, m)));
  const notes = [`Wczytano bryły: ${places.length}`, ...(holes.length ? [`rozpoznano otwory: ${holeList(doc, holes)}`] : []), ...(damaged?.meshed ? [`uszkodzone w pliku i wczytane jako siatka: ${damaged.meshed}`] : []), ...(damaged?.skipped ? [`pominięte: ${damaged.skipped}`] : [])];
  line.print(notes.join('; '));
  toast(notes.join('; '));
}

/** Zaznaczone bryły, a bez zaznaczenia wszystkie widoczne. */
function solidsToSave() {
  const chosen = placedSolids(doc, (e) => selection.ids.has(e.id));
  return (chosen.length ? chosen : placedSolids(doc, (e) => doc.isVisible(e))).map((s) => s.solid);
}

async function saveStep(): Promise<void> {
  const all = solidsToSave();
  const exact = all.filter((e) => e.shape.brep);
  if (!exact.length) { toast(all.length ? 'Te bryły są samą siatką. STEP wymaga dokładnego kształtu, zapisz je jako STL' : 'Rysunek nie ma brył'); return; }
  if (!kernelReady()) toast(LOADING);
  try {
    const { text = '' } = await solve({ op: 'stepOut', a: exact.map((e) => ({ brep: e.shape.brep!, m: e.m })), toMm: UNIT_MM[doc.modelSettings.units] }).done;
    const m = await saveFile(`${title()}.step`, text);
    toast(exact.length < all.length ? `${m}. Pominięto siatki: ${all.length - exact.length}` : m);
  } catch (e) { toast(e instanceof Error ? e.message : 'Nie udało się zapisać pliku STEP'); }
}

async function saveStl(): Promise<void> {
  const all = solidsToSave();
  if (!all.length) { toast('Rysunek nie ma brył'); return; }
  toast(await saveFile(`${title()}.stl`, writeStl(all, UNIT_MM[doc.modelSettings.units])));
}

/** Przełącza widok 3D. Arkusze są płaskie, więc najpierw przechodzi do modelu. */
function toggleSpace(): void {
  if (space.visible) space.close();
  else {
    canvas.endAdjust(true);
    if (doc.layout) { settleBlock(() => { selection.clear(); doc.activate(MODEL); toggleSpace(); }); return; }
    space.open();
  }
  spaceButton.setAttribute('aria-pressed', String(space.visible));
  canvas.redraw();
}

/** Kończy edycję bloku. Zwraca false, gdy bloku nie da się zapisać. */
function closeBlock(keep: boolean): boolean {
  if (cad.active) cad.cancel();
  const problem = keep ? blockProblem(doc) : null;
  if (problem) { toast(problem); return false; }
  const name = doc.session?.block;
  doc.transact(keep ? 'Zapis bloku' : 'Odrzucenie zmian w bloku', (tx) => endBlockEdit(doc, tx, keep));
  line.print(keep ? `Zapisano blok „${name}”` : `Odrzucono zmiany w bloku „${name}”`);
  return true;
}

/** Pliki i wydruk dotyczą całego rysunku, więc najpierw trzeba rozstrzygnąć, co z edytowanym blokiem. */
function settleBlock(then: () => void): void {
  canvas.endAdjust(true);
  if (!doc.session) { then(); return; }
  const box = $<HTMLDialogElement>('confirm');
  const go = (keep: boolean) => () => { box.close(); if (closeBlock(keep)) then(); };
  box.replaceChildren(
    h('h2', { id: 'confirm-title', tabIndex: -1, autofocus: true }, `Edytujesz blok „${doc.session.block}”`),
    h('div', { class: 'body' }, h('p', {}, 'Zapisz blok albo odrzuć jego zmiany, a potem przejdę dalej.')),
    h('div', { class: 'foot' },
      h('button', { type: 'button', class: 'btn', onclick: () => box.close() }, 'Wróć do bloku'),
      h('button', { type: 'button', class: 'btn', onclick: go(false) }, 'Odrzuć zmiany'),
      h('button', { type: 'button', class: 'btn main', onclick: go(true) }, 'Zapisz blok')));
  box.showModal();
}

/** Pyta tylko wtedy, gdy są niezapisane zmiany. */
function guard(then: () => void): void {
  if (doc.session) { settleBlock(() => guard(then)); return; }
  if (doc.revision === savedAt || doc.isEmpty) { then(); return; }
  const box = $<HTMLDialogElement>('confirm');
  box.replaceChildren(
    h('h2', { id: 'confirm-title' }, 'Rysunek ma niezapisane zmiany'),
    h('div', { class: 'body' }, h('p', {}, 'Jeśli przejdziesz dalej bez zapisu, zmiany przepadną.')),
    h('div', { class: 'foot' },
      h('button', { type: 'button', class: 'btn', onclick: () => box.close() }, 'Wróć do rysunku'),
      h('button', { type: 'button', class: 'btn', onclick: () => { box.close(); then(); } }, 'Porzuć zmiany'),
      h('button', { type: 'button', class: 'btn main', onclick: async () => { box.close(); await saveDrawing(); if (doc.revision === savedAt) then(); } }, 'Zapisz i przejdź dalej')));
  box.showModal();
}

async function saveDrawing(): Promise<void> {
  await views.ready();
  const at = doc.revision;
  const m = await saveFile(`${title()}${EXTENSION}`, save(doc));
  if (m.startsWith('Zapisano')) savedAt = at;
  toast(m);
}

const actions: Record<string, () => void | Promise<void>> = {
  new: () => guard(() => { cad.cancel(); selection.clear(); places.clear(); emptyDrawing(doc); fileName.value = 'Bez nazwy'; savedAt = doc.revision; fit(); }),
  open: () => guard(() => $('file-input').click()),
  image: () => { swap = null; $('image-input').click(); },
  pdf: () => $('pdf-input').click(),
  // Okno otwiera się dopiero po zamknięciu transakcji komendy, bo samo zapisuje osobny krok.
  'hole-edit': () => queueMicrotask(() => { const now = targetHole(doc); if (now?.spec.slot) openPocket((spec, all) => {
    // Nowy obrys wskazuje się na rysunku, więc robi to komenda frezowania; zmiana wymiarów idzie zwykłą drogą.
    if ('kind' in spec && spec.kind === 'shape') { const again = takePending(); if (again) { holdPocket({ ...spec, again }); run(spec.boss ? 'BOSS' : 'POCKET'); } return; }
    holdChange(spec as HoleSpec, all); run('HOLEEDIT');
  }, now); else if (now) openHole((spec, all) => { holdChange(spec, all); run('HOLEEDIT'); }, now); }),
  pocket: () => queueMicrotask(() => openPocket((plan) => { holdPocket(plan as PocketPlan); run('POCKET'); }, undefined, profilesOf(selection.entities, { doc }).length > 0)),
  boss: () => queueMicrotask(() => openPocket((plan) => { holdPocket(plan as PocketPlan); run('BOSS'); }, undefined, profilesOf(selection.entities, { doc }).length > 0, 'boss')),
  rib: () => queueMicrotask(() => openPocket((plan) => { holdPocket(plan as PocketPlan); run('RIB'); }, undefined, ribLines(selection.entities, 1).length > 0, 'rib')),
  bolt: () => queueMicrotask(() => {
    const pair = boltPair([...doc.entities.values()].filter((e): e is SolidEnt => e.type === 'solid' && !e.shape.screw), selection.entities);
    const known = pair && pair !== 'lid' ? pair : null;
    const now = known && known.lid.covers === known.shell.id ? boltsNow(known.lid, UNIT_MM[doc.modelSettings.units]) : null;
    openBolt((plan) => { holdBolts(plan); run('BOLT'); }, { round: !!known && (roundMouth(known.shell.shape) || now?.count != null), ready: !!known, now });
  }),
  lid: () => queueMicrotask(() => {
    const pair = lidPair(doc, selection.entities);
    openLid((plan) => { holdLid(plan); run('LID'); }, !!lidTarget([...doc.entities.values()].filter((e): e is SolidEnt => e.type === 'solid' && !e.shape.screw), selection.entities), pair && lidNow(pair.lid, UNIT_MM[doc.modelSettings.units]));
  }),
  hole: () => queueMicrotask(() => openHole((spec) => { holdHole(spec); run('HOLE'); })),
  // Miejsca otworów wskazuje się na rysunku płaskim, bo tam działa przyciąganie i współrzędne.
  flat: () => { if (space.visible) toggleSpace(); },
  gtol: () => queueMicrotask(() => openFrame(doc, null, (rows, note) => { holdFrame({ rows, note }); run('GTOL'); })),
  parts: () => queueMicrotask(() => { const [e] = selection.entities; if (e?.type === 'parts') editParts(e); }),
  save: () => settleBlock(() => void saveDrawing()),
  dxf: () => settleBlock(async () => { await views.ready(); const list = dxfPackage(doc, title()); const saved = list.length > 1 ? await saveFile(`${title()}.zip`, zip(list)) : await saveFile(`${title()}.dxf`, list[0]!.data); const m = list.length > 1 && saved.startsWith('Zapisano') ? `${saved}: DXF i obrazy (${list.length - 1})` : saved; toast(placedSolids(doc).length ? `${m}. Bryły są w nim siatkami; dokładny kształt zapisuje STEP` : m); }),
  plot: () => settleBlock(async () => { await views.ready(); if (doc.layout) openSheetPlot(doc, title(), toast); else openPlot(doc, view, title(), toast); }),
  // Zakładkę wolno zmienić dopiero po zamknięciu transakcji komendy.
  views: () => queueMicrotask(newViewSheet),
  sheet: () => newSheet(),
  space: () => toggleSpace(),
  'space-open': () => queueMicrotask(() => { if (!space.visible) toggleSpace(); }),
  step: () => settleBlock(() => void saveStep()),
  stl: () => settleBlock(() => void saveStl()),
  layers: () => { document.body.classList.remove('no-panel'); savePrefs(); $('layers').scrollIntoView({ block: 'start' }); },
  help: () => openHelp(),
  sample: () => guard(() => { cad.cancel(); selection.clear(); places.clear(); sampleDrawing(doc); fileName.value = 'Kołnierz'; savedAt = doc.revision; fit(); }),
};

function openHelp(): void {
  const box = $<HTMLDialogElement>('help');
  const table = (name: string, rows: (readonly [string, string])[]) => h('div', { class: 'keep' }, h('h3', {}, name), h('table', {}, h('tbody', {}, ...rows.map(([a, b]) => h('tr', {}, h('td', {}, a), h('td', {}, b))))));
  const list = (cmds: typeof COMMANDS) => cmds.map((c) => [c.aliases[0] ? `${c.name}, ${c.aliases[0]}` : c.name, c.label] as const);
  box.replaceChildren(
    h('h2', { id: 'help-title', tabIndex: -1, autofocus: true }, 'Komendy i skróty'),
    h('div', { class: 'body' },
      table('Jak podawać punkty', [['10,20', 'współrzędne X,Y'], ['@30,0', 'przesunięcie od ostatniego punktu'], ['@50<45', 'długość i kąt'], ['50', 'długość w kierunku kursora'], ['Enter, spacja', 'zatwierdza albo powtarza ostatnią komendę'], ['Esc', 'przerywa'], ["'ZOOM", 'uruchamia widok w trakcie innej komendy']]),
      table('Mysz i dotyk', [['Kółko', 'powiększa w miejscu kursora'], ['Środkowy przycisk', 'przesuwa kartkę'], ['Prawy przycisk', 'działa jak Enter'], ['Okno w prawo', 'zaznacza obiekty w całości w środku'], ['Okno w lewo', 'zaznacza także przecięte'], ['Dwuklik', 'otwiera blok, tekst albo widok w rzucie'], ['Dwa palce', 'przesuwają i powiększają']]),
      table('Klawisze', [['F3', 'przyciąganie do obiektów'], ['F7', 'siatka'], ['F8', 'ortho'], ['F9', 'skok do siatki'], ['F10', 'śledzenie biegunowe'], ['Ctrl+Z, Ctrl+Y', 'cofnij, ponów'], ['Ctrl+C, Ctrl+V', 'kopiuj, wklej'], ['Ctrl+A', 'zaznacz wszystko'], ['Delete', 'usuń zaznaczone']]),
      table('Rysowanie', list(DRAW)), table('Opis rysunku', list([...TOLERANCES, ...GTOL, ...LEADERS, ...PARTS])), table('Obrazy i podkłady', list([...IMAGES, ...UNDERLAYS])), table('Zmiany', list(MODIFY)), table('Bryły 3D', list([...SOLIDS, ...HOLES, ...HOLE_EDITS, ...VIEWS])), table('Widok i pliki', list([...VIEW, ...SPACE]))),
    h('div', { class: 'foot' },
      h('button', { type: 'button', class: 'btn', onclick: () => { box.close(); void actions['sample']!(); } }, 'Otwórz rysunek przykładowy'),
      h('button', { type: 'button', class: 'btn main', onclick: () => box.close() }, 'Zamknij')));
  box.showModal();
}

$<HTMLInputElement>('file-input').addEventListener('change', (e) => {
  const input = e.target as HTMLInputElement;
  const files = [...(input.files ?? [])];
  input.value = '';
  const drawing = files.find((f) => DRAWINGS.test(f.name));
  if (drawing) void open(drawing, files.filter((f) => !DRAWINGS.test(f.name))); else if (files.length) void addPictures(files);
});
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => { e.preventDefault(); take(e.dataTransfer?.files ?? []); });

// ── Zakładki: model i arkusze ───────────────────────────────────────────────

/** Ostatni widok każdej zakładki. */
const places = new Map<number, { center: Vec; scale: number }>();
doc.onActivate((to, from) => {
  views.retry();
  places.set(from, { center: view.center, scale: view.scale });
  view.forget();
  if (to !== MODEL && space.visible) { space.close(); spaceButton.setAttribute('aria-pressed', 'false'); }
  const p = places.get(to);
  if (p) { view.center = p.center; view.scale = p.scale; } else fit();
});

/** Przechodzi na zakładkę. Otwarty blok trzeba najpierw zapisać albo odrzucić. */
function goTo(space: number): void {
  if (space === doc.active) return;
  settleBlock(() => { if (cad.active) cad.cancel(); selection.clear(); doc.activate(space); });
}

function newSheet(): void {
  settleBlock(() => {
    if (cad.active) cad.cancel();
    selection.clear();
    // Kolejne arkusze przejmują format i dane tabelki z ostatniego.
    const last = doc.layout ?? doc.layoutList.at(-1);
    const info = last ? { width: last.width, height: last.height, frame: last.frame, title: last.title, author: last.author } : { title: title() };
    const l = doc.transact('Nowy arkusz', (tx) => addLayout(doc, tx, { ...info, date: today() }));
    doc.activate(l.id);
  });
}

/** Arkusz z kompletem rzutów. Zaznaczone bryły ograniczają go do siebie. */
function newViewSheet(): void {
  settleBlock(() => {
    const chosen = selection.entities.filter((e) => e.type === 'solid' || e.type === 'insert').map((e) => e.id);
    const sources = chosen.length && doc.views.box(chosen) ? chosen : null;
    const last = doc.layoutList.at(-1);
    const info = last ? { width: last.width, height: last.height, frame: last.frame, title: last.title, author: last.author } : { title: title() };
    const l = doc.transact('Rzuty brył', (tx) => addViewSheet(doc, tx, { ...info, date: today() }, sources));
    if (!l) { toast('Model nie ma brył, które da się rzutować. Utwórz bryłę albo wczytaj ją ze STEP'); return; }
    selection.clear();
    doc.activate(l.id);
    line.print('Rzuty zmieniają się razem z bryłami. Kolejne dodasz komendą RZUTY, a wymiary wstawisz prosto na rzucie');
  });
}

function copySheet(id: number): void {
  settleBlock(() => { const l = doc.transact('Powielenie arkusza', (tx) => duplicateLayout(doc, tx, id)); if (l) { selection.clear(); doc.activate(l.id); } });
}

function removeSheet(id: number): void {
  settleBlock(() => {
    const name = doc.layouts.get(id)?.name;
    selection.clear();
    doc.transact('Usunięcie arkusza', (tx) => tx.removeLayout(id));
    toast(`Usunięto arkusz „${name}”. Ctrl+Z go przywróci`);
  });
}

function refreshTabs(): void {
  const bar = $('tabs');
  const tab = (id: number, name: string) => h('button', {
    type: 'button', role: 'tab', 'aria-selected': String(doc.active === id), 'data-space': id, title: id === MODEL ? 'Rysunek w naturalnych wymiarach' : name,
    onclick: () => goTo(id),
    ondblclick: () => { if (id === MODEL) return; document.body.classList.remove('no-panel'); (document.getElementById('s-name') as HTMLInputElement | null)?.select(); },
  }, name);
  const next = [tab(MODEL, 'Model'), ...doc.layoutList.map((l) => tab(l.id, l.name))];
  const same = next.length === bar.childElementCount - 1 && next.every((b, i) => { const old = bar.children[i] as HTMLElement; return old.textContent === b.textContent && old.dataset['space'] === b.dataset['space'] && old.getAttribute('aria-selected') === b.getAttribute('aria-selected'); });
  if (same) return;
  bar.replaceChildren(...next, h('button', { type: 'button', class: 'add', title: 'Dodaj arkusz do wydruku', 'aria-label': 'Dodaj arkusz', onclick: newSheet }, icon(ICONS['plus']!)));
  bar.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

canvas.onAdjust = () => {
  const bar = $('view-bar');
  const vp = canvas.adjusting;
  bar.hidden = !vp;
  if (!vp) { bar.replaceChildren(); return; }
  const old = bar.querySelector('select');
  const options = [...new Set([...SCALES, vp.scale])].sort((a, b) => a - b);
  if (old && options.length === old.options.length) { old.value = String(vp.scale); return; }
  const scale = h('select', { 'aria-label': 'Skala rzutu', onchange: () => canvas.adjustScale(Number(scale.value)) }, ...options.map((s) => h('option', { value: String(s), selected: s === vp.scale }, scaleLabel(s))));
  bar.replaceChildren(
    h('div', {}, h('b', {}, 'Widok w rzucie'), ' ', h('span', {}, matchMedia('(pointer: coarse)').matches ? 'Przesuń palcem, skalę zmień dwoma' : 'Przeciągnij, a skalę zmień kółkiem')),
    scale,
    h('button', { type: 'button', class: 'btn', onclick: () => canvas.adjustFit() }, 'Cały rysunek'),
    h('button', { type: 'button', class: 'btn main', onclick: () => canvas.endAdjust(true) }, 'Gotowe'),
    h('button', { type: 'button', class: 'btn', onclick: () => canvas.endAdjust(false) }, 'Anuluj'));
};

// ── Paski ───────────────────────────────────────────────────────────────────

const undo = h('button', { type: 'button', 'aria-label': 'Cofnij', title: 'Cofnij (Ctrl+Z)', onclick: () => run('UNDO') }, icon(ICONS['undo']!));
const redo = h('button', { type: 'button', 'aria-label': 'Ponów', title: 'Ponów (Ctrl+Y)', onclick: () => run('REDO') }, icon(ICONS['redo']!));
function updateUndo(): void { undo.disabled = !doc.canUndo; redo.disabled = !doc.canRedo; }

const fileButton = (action: string, glyph: string, label: string, hint: string) =>
  h('button', { type: 'button', title: hint, 'aria-label': hint, onclick: () => void actions[action]!() }, icon(ICONS[glyph]!), h('span', {}, label));
$('file-actions').append(undo, redo, fileButton('new', 'new', 'Nowy', 'Nowy rysunek'), fileButton('open', 'open', 'Otwórz', 'Otwórz plik DXF lub Cad-lite'), fileButton('save', 'save', 'Zapisz', 'Zapisz rysunek'), h('button', { type: 'button', class: 'text', title: 'Eksportuj DXF', 'aria-label': 'Eksportuj DXF', onclick: () => void actions['dxf']!() }, 'DXF'), fileButton('plot', 'plot', 'PDF', 'Wydruk do PDF'));

function run(name: string): void {
  cad.run(name);
  if (matchMedia('(pointer: fine)').matches) line.focus();
}

const GROUPS: [string, string[]][] = [
  ['Rysuj', ['LINE', 'PLINE', 'CIRCLE', 'ARC', 'RECTANG', 'POLYGON', 'ELLIPSE', 'POINT', 'HATCH', 'TEXT']],
  ['Wymiaruj', ['DIMLINEAR', 'DIMALIGNED', 'DIMRADIUS', 'DIMDIAMETER', 'DIMHALF', 'DIMANGULAR', 'DIMTOL', 'GTOL', 'DATUM']],
  ['Opisz', ['LEADER', 'LEADERADD', 'SURFACE', 'HOLENOTE', 'HOLETABLE', 'BALLOON', 'PARTSLIST']],
  ['Zmień', ['MOVE', 'COPY', 'ROTATE', 'SCALE', 'MIRROR', 'TRIM', 'EXTEND', 'OFFSET', 'FILLET', 'CHAMFER', 'ARRAY', 'JOIN', 'EXPLODE', 'ERASE']],
  ['Bryły', ['EXTRUDE', 'REVOLVE', 'BOX', 'CYLINDER', 'SPHERE', 'UNION', 'SUBTRACT', 'INTERSECT', 'FILLETEDGE', 'CHAMFEREDGE', 'DRAFTFACE', 'SHELL', 'LID', 'BOLT', 'SCREWS', 'HOLE', 'POCKET', 'BOSS', 'RIB', 'THREAD', 'HOLEEDIT', 'HOLEPATTERN', 'HOLEMOVE', 'HOLEERASE', 'HOLEFIND', 'MOVEZ', 'ROTATE3D']],
  ['Bloki', ['BLOCK', 'INSERT', 'BEDIT']],
  ['Podkład', ['IMAGE', 'PDFATTACH', 'IMAGESCALE']],
  ['Arkusz', ['MVIEW', 'VIEWBASE', 'SECTIONVIEW', 'STEPSECTION', 'PROFILEVIEW', 'HALFVIEW', 'CUTOUT', 'DETAILVIEW', 'BREAKVIEW', 'ARRANGEVIEWS']],
  ['Zmierz', ['DIST', 'AREA']],
];
$('tools').append(...GROUPS.flatMap(([name, list]) => [h('h2', {}, name), h('div', {}, ...list.map((n) => {
  const c = cad.find(n)!;
  return h('button', { type: 'button', 'data-cmd': n, title: `${c.label} (${c.aliases[0] ?? n})`, 'aria-label': c.label, onclick: () => run(n) }, icon(ICONS[n]!));
}))]));

const viewButton = (glyph: string, label: string, fn: (b: HTMLElement) => void) => { const b: HTMLButtonElement = h('button', { type: 'button', title: label, 'aria-label': label, onclick: () => fn(b) }, icon(ICONS[glyph]!)); return b; };
const spaceButton = h('button', { type: 'button', class: 'text', title: 'Widok 3D', 'aria-label': 'Widok 3D', 'aria-pressed': 'false', onclick: () => run('3D') }, '3D');
$('view-tools').append(
  viewButton('layers', 'Panel warstw i właściwości', () => { document.body.classList.toggle('no-panel'); savePrefs(); }),
  viewButton('fit', 'Pokaż cały rysunek', fit),
  spaceButton,
  viewButton('plus', 'Powiększ', () => (space.visible ? space : canvas).zoom(1.5)),
  viewButton('minus', 'Pomniejsz', () => (space.visible ? space : canvas).zoom(1 / 1.5)),
  viewButton('hand', 'Przesuwanie kartki', (b) => { canvas.hand = space.hand = !canvas.hand; b.setAttribute('aria-pressed', String(canvas.hand)); $('overlay').classList.toggle('pan', canvas.hand); }),
  viewButton('help', 'Komendy i skróty', openHelp));

type Flag = 'grid' | 'snapGrid' | 'ortho' | 'polar' | 'osnap' | 'weights';
const FLAGS: [Flag, string, string][] = [['osnap', 'Przyciąganie', 'F3'], ['grid', 'Siatka', 'F7'], ['ortho', 'Ortho', 'F8'], ['snapGrid', 'Skok', 'F9'], ['polar', 'Biegunowe', 'F10'], ['weights', 'Grubości', '']];
const flagButtons = new Map<Flag, HTMLButtonElement>();
function toggle(f: Flag): void {
  modes[f] = !modes[f];
  // Ortho i śledzenie biegunowe wykluczają się, tak jak w innych programach.
  if (modes[f] && f === 'ortho') modes.polar = false;
  if (modes[f] && f === 'polar') modes.ortho = false;
  for (const [k, b] of flagButtons) b.setAttribute('aria-pressed', String(modes[k]));
  savePrefs();
  canvas.redraw();
  canvas.retrack();
}
const coords = h('output', { 'aria-label': 'Współrzędne kursora' }, '0, 0');
const layerNote = h('span', { class: 'end' });
for (const [f, label, key] of FLAGS) flagButtons.set(f, h('button', { type: 'button', 'aria-pressed': String(modes[f]), title: key ? `${label} (${key})` : label, onclick: () => toggle(f) }, label));
const snapMore = h('button', { type: 'button', 'aria-label': 'Wybór punktów przyciągania', title: 'Które punkty przyciągają', onclick: () => snapMenu() }, '▾');
$('status').append(coords, flagButtons.get('osnap')!, snapMore, ...FLAGS.slice(1).map(([f]) => flagButtons.get(f)!), layerNote);
canvas.onCursor = (p: Vec) => { coords.textContent = `${formatNumber(p.x, 3)}, ${formatNumber(p.y, 3)}`; };
space.onCursor = canvas.onCursor;
function editParts(e: PartsEnt): void {
  if (cad.active) cad.cancel();
  if (!doc.isEditable(e)) { toast('Warstwa wykazu jest zablokowana'); return; }
  // Zaznaczenie zasłania treść, więc po edycji znika i od razu widać wynik.
  $('parts').addEventListener('close', () => selection.clear(), { once: true });
  openParts(doc, e, toast, (csv) => void saveFile(`${title()} - wykaz.csv`, csv).then(toast));
}
function editFrame(e: LeaderEnt): void {
  if (cad.active) cad.cancel();
  if (!doc.isEditable(e)) { toast('Warstwa ramki jest zablokowana'); return; }
  openFrame(doc, e, (rows, text) => doc.transact('Ramka tolerancji', (tx) => tx.modify(e.id, (x) => (isFrame(x) ? { ...x, text, frame: { ...x.frame, rows } } : x))));
}
canvas.onEdit = (e) => {
  if (isFrame(e)) { editFrame(e); return; }
  if (e.type === 'parts') { editParts(e); return; }
  if (e.type === 'insert') { cad.run('BEDIT'); return; }
  document.body.classList.remove('no-panel'); if (e.type === 'text' || e.type === 'dim' || e.type === 'leader') panel.focusText();
};

function snapMenu(): void {
  const old = document.getElementById('snap-menu');
  if (old) { old.remove(); return; }
  const at = snapMore.getBoundingClientRect();
  const menu = h('div', { id: 'snap-menu' }, ...SNAPS.map((s) => {
    const c = h('input', { type: 'checkbox', checked: modes.snaps.has(s.kind), onchange: () => { if (c.checked) modes.snaps.add(s.kind); else modes.snaps.delete(s.kind); savePrefs(); } });
    return h('label', {}, c, s.label);
  }));
  menu.style.left = `${Math.max(6, Math.min(at.left - 60, innerWidth - 200))}px`;
  menu.style.bottom = `${innerHeight - at.top + 6}px`;
  document.body.append(menu);
  const close = (e: Event) => { if (!menu.contains(e.target as Node) && e.target !== snapMore) { menu.remove(); removeEventListener('pointerdown', close); } };
  addEventListener('pointerdown', close);
}

// ── Klawiatura ──────────────────────────────────────────────────────────────

addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  const target = e.target as HTMLElement;
  const inCommand = target.id === 'command-input';
  // Pole wyboru, lista i kolor nie mają tekstu, więc Ctrl+Z ma w nich cofać zmianę rysunku.
  const wordless = target.tagName === 'SELECT' || /^(checkbox|color)$/.test((target as HTMLInputElement).type ?? '');
  const inField = !inCommand && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) && !(wordless && (e.ctrlKey || e.metaKey));
  const flag = FLAGS.find(([, , k]) => k && k === e.key);
  if (flag) { e.preventDefault(); toggle(flag[0]); return; }
  if (e.key === 'F1') { e.preventDefault(); openHelp(); return; }
  if (e.key === 'Escape') { if (inField) target.blur(); else { (document.getElementById('command-input') as HTMLInputElement).value = ''; escape(); } return; }
  if (inField) return;
  const typing = inCommand && !line.empty;
  if (e.ctrlKey || e.metaKey) {
    const key = e.key.toLowerCase();
    if (typing && 'acvxz'.includes(key)) return;
    const go: Record<string, () => void> = {
      z: () => run(e.shiftKey ? 'REDO' : 'UNDO'), y: () => run('REDO'), s: () => void actions['save']!(), o: () => void actions['open']!(), p: () => void actions['plot']!(),
      a: () => selection.replace([...doc.entities.values()].filter((x) => doc.isEditable(x)).map((x) => x.id)),
      c: () => { const n = copyToClipboard({ doc, selection }); if (n) { expectCopy(); line.print(`Skopiowano: ${n}`); } },
      x: () => { if (copyToClipboard({ doc, selection })) { expectCopy(); run('ERASE'); } },
      v: () => { asked = 'paste'; clearTimeout(pasteTimer); pasteTimer = window.setTimeout(paste, 80); },
    };
    if (!go[key]) return;
    // Skróty schowka muszą dojść do przeglądarki, bo dopiero ona daje dostęp do obrazu z innego programu.
    if (!'cxv'.includes(key)) e.preventDefault();
    go[key]!();
    return;
  }
  if (e.key === 'Delete' && !typing) { e.preventDefault(); if (selection.size && !cad.active) run('ERASE'); return; }
  // Skupiony przycisk obsługuje Enter i spację sam.
  if (inCommand || (target.tagName === 'BUTTON' && (e.key === 'Enter' || e.key === ' '))) return;
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (!canvas.endAdjust(true)) line.submit(); return; }
  if (e.key.length === 1 && !e.altKey) line.focus();
});

/** Skrót schowka, na który czeka zdarzenie przeglądarki. Bez niego wklejanie do pola komendy działa zwyczajnie. */
let asked: 'copy' | 'paste' | null = null;
let pasteTimer = 0;
function expectCopy(): void { asked = 'copy'; setTimeout(() => { if (asked === 'copy') asked = null; }, 100); }
function paste(files: readonly File[] = []): void {
  clearTimeout(pasteTimer);
  asked = null;
  if (files.length) void addPictures(files); else run('PASTECLIP');
}
addEventListener('paste', (e) => {
  if (asked !== 'paste') return;
  e.preventDefault();
  paste([...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/')));
});
for (const type of ['copy', 'cut'] as const) addEventListener(type, (e) => {
  if (asked !== 'copy') return;
  asked = null;
  // Obraz skopiowany wcześniej w innym programie nie może wygrać z obiektami skopiowanymi teraz.
  e.clipboardData?.setData('text/plain', 'Obiekty z Cad-lite');
  e.preventDefault();
});

// ── Pamięć przeglądarki ─────────────────────────────────────────────────────

function loadPrefs(): void {
  try {
    const p = JSON.parse(recall(PREFS) ?? '{}') as Partial<Record<Flag, boolean>> & { snaps?: SnapKind[]; panel?: boolean };
    for (const f of ['grid', 'snapGrid', 'ortho', 'polar', 'osnap', 'weights'] as const) if (typeof p[f] === 'boolean') modes[f] = p[f]!;
    if (Array.isArray(p.snaps)) modes.snaps = new Set(p.snaps.filter((k) => SNAPS.some((s) => s.kind === k)));
    if (p.panel === false || (p.panel === undefined && innerWidth <= 1000)) document.body.classList.add('no-panel');
  } catch { if (innerWidth <= 1000) document.body.classList.add('no-panel'); }
}
function savePrefs(): void {
  const { grid, snapGrid, ortho, polar, osnap, weights } = modes;
  try { localStorage.setItem(PREFS, JSON.stringify({ grid, snapGrid, ortho, polar, osnap, weights, snaps: [...modes.snaps], panel: innerWidth <= 1000 ? undefined : !document.body.classList.contains('no-panel') })); } catch { /* bez pamięci przeglądarki program działa dalej */ }
}

let saveTimer = 0;
const state = () => ({ name: fileName.value, data: save(doc), dirty: doc.revision !== savedAt });
/** Kopia robocza na wypadek zamknięcia karty; pomijana przy bardzo dużych rysunkach. */
function autosave(): void {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    if ([...doc.blocks.values()].reduce((n, b) => n + b.entities.length, doc.entitiesOf(MODEL).size) > 150_000) return;
    void keepDraft(AUTOSAVE, JSON.stringify(state()));
  }, 1200);
}

interface Hot { data?: unknown; snapshot(fn: () => unknown): void; ready?(fn: (data: unknown) => void): void }
const hot = (globalThis as { claude?: { hot?: Hot } }).claude?.hot;

async function start(kept: unknown): Promise<void> {
  const restore = (raw: unknown): boolean => {
    try {
      const s = (typeof raw === 'string' ? JSON.parse(raw) : raw) as { name: string; data: string; dirty?: boolean } | null;
      if (!s?.data) return false;
      show(parse(s.data), s.name);
      // Kopia robocza to nie plik: zmiany nadal są niezapisane.
      if (s.dirty) savedAt = -1;
      return true;
    } catch { return false; }
  };
  let stored: string | null = null;
  try { stored = recall(AUTOSAVE); } catch { /* prywatny tryb przeglądarki */ }
  if (!restore(kept) && !restore(await fetchDraft(AUTOSAVE, stored))) { sampleDrawing(doc); savedAt = doc.revision; fit(); }
  hot?.snapshot(state);
  doc.onChange(() => { autosave(); queueNote(); });
  fileName.addEventListener('change', autosave);
  refreshNote();
  updateUndo();
}

/** Odświeża napisy dopiero po całej transakcji, bo w jej trakcie rysunek jest w stanie przejściowym. */
let noteQueued = false;
function queueNote(): void {
  if (noteQueued) return;
  noteQueued = true;
  queueMicrotask(() => { noteQueued = false; refreshNote(); });
}

function refreshBlockBar(): void {
  const bar = $('block-bar');
  const { session } = doc;
  bar.hidden = !session;
  if (!session || bar.dataset['block'] === session.block) return;
  bar.dataset['block'] = session.block;
  let n = session.insert ? 1 : 0;
  for (const e of doc.everything()) if (e.type === 'insert' && e.block === session.block) n++;
  bar.replaceChildren(
    h('div', {}, h('b', {}, `Blok „${session.block}”`), ' ', h('span', {}, n > 1 ? `Zapis zmieni wszystkie wstawienia (${n})` : n ? 'Jedno wstawienie' : 'Brak wstawień')),
    h('button', { type: 'button', class: 'btn main', onclick: () => closeBlock(true) }, 'Zapisz blok'),
    h('button', { type: 'button', class: 'btn', onclick: () => closeBlock(false) }, 'Odrzuć'));
}

doc.onNotice((m) => { line.print(m); toast(m); });

function refreshNote(): void {
  if (!doc.session) delete $('block-bar').dataset['block'];
  refreshBlockBar();
  refreshTabs();
  const { settings, layout } = doc;
  if (layout) { layerNote.textContent = `${settings.currentLayer} · ${paperName(layout.width, layout.height)} · mm papieru`; return; }
  layerNote.textContent = `${settings.currentLayer} · ${settings.units} · ${settings.annoScale >= 1 ? `1:${settings.annoScale}` : `${1 / settings.annoScale}:1`}`;
}

line.print('Wybierz narzędzie albo wpisz komendę. Lista komend jest pod znakiem zapytania.');
if (!canvas.renderer) toast('Przeglądarka nie obsługuje WebGL2. Rysowanie działa, ale duże pliki będą wolniejsze');
if (hot?.ready) hot.ready((data) => void start(data)); else void start(hot?.data);

// Dostęp z konsoli do eksperymentów i testów w przeglądarce.
Object.assign(globalThis, { cadlite: { doc, view, cad, selection, canvas, space, modes } });
