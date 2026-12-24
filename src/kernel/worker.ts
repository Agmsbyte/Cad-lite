import type { OpenCascadeInstance } from 'replicad-opencascadejs';
import { runJob } from './ops';
import { type Job, type JobResult, KernelError } from './protocol';

export type Request = { url: string } | { job: Job };
export type Reply = { t: 'ready' } | { t: 'done'; result: JobResult } | { t: 'failed'; message: string; fatal: boolean };

const post = (r: Reply) => (self as unknown as { postMessage(r: Reply): void }).postMessage(r);
let oc: OpenCascadeInstance | null = null;

self.onmessage = async ({ data }: MessageEvent<Request>) => {
  try {
    if ('url' in data) {
      const { default: init } = await import(/* @vite-ignore */ data.url) as typeof import('replicad-opencascadejs');
      oc = await init({ locateFile: () => data.url.replace(/occt\.js.*$/, 'occt.wasm'), print: () => {}, printErr: () => {} } as Parameters<typeof init>[0]);
      post({ t: 'ready' });
    } else post({ t: 'done', result: runJob(oc!, data.job) });
  } catch (e) {
    // Po awarii samego silnika jego pamięć może być uszkodzona, więc wątek trzeba uruchomić od nowa.
    const known = e instanceof KernelError;
    post({ t: 'failed', message: e instanceof Error ? e.message : String(e), fatal: !known });
  }
};
