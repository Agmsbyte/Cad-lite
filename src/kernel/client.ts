import { type Job, type JobResult, KernelError } from './protocol';
import type { Reply, Request } from './worker';
import KernelWorker from './worker?worker&inline';

export interface Task { readonly done: Promise<JobResult>; cancel(): void }

let worker: Worker | null = null;
let ready = false;
let queue: { job: Job; ok: (r: JobResult) => void; fail: (e: Error) => void }[] = [];
let busy = false;

/** Czy silnik trzeba dopiero pobrać? Interfejs uprzedza wtedy, że pierwsza operacja potrwa dłużej. */
export const kernelReady = (): boolean => ready;

const post = (r: Request) => worker!.postMessage(r);

function stop(): void {
  worker?.terminate();
  worker = null;
  ready = busy = false;
}

/** Zatrzymuje wątek; zadania z kolejki przechodzą do nowego. */
function restart(): void {
  stop();
  if (queue.length) start();
}

function failAll(message: string): void {
  const all = queue;
  queue = [];
  stop();
  for (const x of all) x.fail(new KernelError(message));
}

function start(): void {
  if (location.protocol === 'file:') {
    failAll('Bryły wymagają otwarcia programu ze strony internetowej. Plik otwarty z dysku nie może wczytać silnika 3D');
    return;
  }
  worker = new KernelWorker();
  worker.onmessage = ({ data }: MessageEvent<Reply>) => {
    if (data.t === 'ready') { ready = true; next(); return; }
    if (!ready) { failAll('Nie udało się wczytać silnika 3D. Sprawdź połączenie i spróbuj ponownie'); return; }
    const x = queue.shift();
    busy = false;
    if (data.t === 'done') x?.ok(data.result); else x?.fail(new KernelError(data.message));
    if (data.t === 'failed' && data.fatal) restart(); else next();
  };
  worker.onerror = (e) => { e.preventDefault(); failAll('Silnik 3D nie uruchomił się w tej przeglądarce'); };
  post({ url: new URL('occt.js', document.baseURI).href });
}

function next(): void {
  if (!ready || busy || !queue.length) return;
  busy = true;
  post({ job: queue[0]!.job });
}

/** Zleca zadanie. Pierwsze wywołanie pobiera silnik (ok. 7 MB). */
export function solve(job: Job): Task {
  let entry: (typeof queue)[number];
  const done = new Promise<JobResult>((ok, fail) => { entry = { job, ok, fail }; queue.push(entry); });
  if (worker) next(); else start();
  return {
    done,
    cancel: () => {
      const i = queue.indexOf(entry);
      if (i < 0) return;
      queue.splice(i, 1);
      entry.fail(new KernelError('Przerwano'));
      // Trwającego liczenia nie da się zatrzymać inaczej niż razem z wątkiem. Nowy startuje w ułamku sekundy.
      if (i === 0 && busy) restart();
    },
  };
}
