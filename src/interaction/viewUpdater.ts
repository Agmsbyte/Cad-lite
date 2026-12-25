import { SPREAD, arrange, noRoom } from '../document/arrange';
import type { Drawing } from '../document/document';
import { frameOf } from '../document/looks';
import { stripsOf } from '../document/steps';
import type { ViewEnt } from '../document/types';
import type { Job } from '../kernel/protocol';
import type { Task } from './command';

/** Pilnuje, żeby rzuty na arkuszach odpowiadały bryłom. Liczy tylko to, co się zmieniło i co ma być widoczne. */
export class ViewUpdater {
  private readonly failed = new Set<string>();
  private work: Promise<void> | null = null;
  private queued = false;

  /** idle mówi, czy wolno teraz zmienić rysunek: komenda w toku ma pierwszeństwo. */
  constructor(private readonly doc: Drawing, private readonly solve: (job: Job) => Task, private readonly say: (message: string) => void, private readonly idle: () => boolean = () => true) {
    doc.onChange(() => this.queue());
  }

  /** Otwarty arkusz; zmiana w modelu czeka, aż ktoś na arkusz zajrzy. Warto zawołać też po zakończeniu komendy. */
  queue(): void {
    if (this.queued) return;
    this.queued = true;
    queueMicrotask(() => { this.queued = false; if (this.doc.layout) void this.ready([this.doc.active]); });
  }

  private next(layouts: readonly number[]): ViewEnt | undefined {
    return this.doc.views.missing(layouts.filter((id) => this.doc.layouts.has(id))).find((e) => !this.failed.has(this.doc.views.key(e)));
  }

  /** Czeka, aż rzuty na podanych arkuszach będą aktualne; bez argumentu – na wszystkich. Przydaje się przed wydrukiem i zapisem. */
  async ready(layouts?: readonly number[]): Promise<void> {
    while (this.next(layouts ?? [...this.doc.layouts.keys()])) {
      this.work ??= this.one(layouts ?? [...this.doc.layouts.keys()]).finally(() => { this.work = null; });
      await this.work;
    }
    this.spread();
  }

  /** Rzuty, które po zmianie brył zaszły na siebie, dostają nowe miejsca. Cofania i ponawiania to nie przerywa. */
  spread(): void {
    const { doc } = this;
    if (doc.busy || doc.session || !this.idle()) return;
    for (const l of doc.layoutList) {
      const was = doc.grownViews(l.id);
      if (!was || doc.views.missing([l.id]).some((e) => !this.failed.has(doc.views.key(e)))) continue;
      doc.settleGrown(l.id);
      // W trakcie cofania układ wraca z historii; nowa transakcja skasowałaby kroki do ponowienia.
      if (doc.canRedo) continue;
      const result = doc.transact('Rozsunięcie rzutów', (tx) => arrange(doc, tx, l, was));
      if (result === 'moved') this.say(`${SPREAD}. Ctrl+Z przywraca poprzedni układ`);
      if (result === 'tight') this.say(noRoom(doc, l));
    }
  }

  private async one(layouts: readonly number[]): Promise<void> {
    const { views } = this.doc;
    const e = this.next(layouts);
    if (!e) return;
    const key = views.key(e);
    const a = views.sources(e);
    const holes = views.features(e);
    const steps = e.section?.path ? stripsOf(e.section) : null;
    try {
      const empty = { visible: [], hidden: [], axes: [] };
      const made = a.length ? (await this.solve({ op: 'project', a, frame: frameOf(e), ...(e.section && { cut: e.section.through, ...(e.section.profile && { only: true as const }), ...(steps && { unfold: steps }) }), ...(e.half && { half: e.half }), ...(e.cutouts && { cutouts: { key: JSON.stringify(e.cutouts), list: views.cutouts(e) } }) }).done).projection ?? empty : empty;
      views.set(key, holes.length ? { ...made, holes } : made);
    } catch (error) {
      // Bez zapamiętania błędu to samo zadanie wracałoby w kółko.
      this.failed.add(key);
      this.say(`Nie udało się przygotować rzutu: ${error instanceof Error ? error.message : String(error)}`);
    }
    this.doc.refreshViews();
  }

  /** Po błędzie wczytania silnika warto spróbować jeszcze raz. */
  retry(): void { this.failed.clear(); this.queue(); }
}
