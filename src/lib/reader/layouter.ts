import type { LayoutOptions, Line } from '#lib/layout/lines.js';
import type { LayoutRequest, LayoutResponse } from './protocol';
import { nextBatch, type Viewport } from './schedule';

export type Rows = ReadonlyMap<number, readonly Line[] | null>;

type Job = {
  readonly key: string;
  readonly indices: readonly number[];
  readonly near: boolean;
};

const CACHED_WIDTHS = 4;

const keyOf = ({ maxChars, indentWidth }: LayoutOptions) =>
  `${String(maxChars)}:${String(indentWidth)}`;

const whenIdle = (callback: () => void) => {
  if (typeof requestIdleCallback === 'function')
    requestIdleCallback(callback, { timeout: 500 });
  else requestAnimationFrame(() => setTimeout(callback));
};

const spawn = () =>
  new Worker(new URL('./layout.worker.ts', import.meta.url), {
    type: 'module'
  });

let spare: Worker | undefined;
let started = false;

export const warmLayout = () => {
  if (started || spare !== undefined || typeof Worker !== 'function') return;
  const worker = spawn();
  worker.addEventListener('error', () => {
    if (spare === worker) spare = undefined;
    worker.terminate();
  });
  spare = worker;
};

export class Layouter {
  readonly #texts: readonly string[];
  readonly #lengths: readonly number[];
  readonly #viewport: () => Viewport;
  readonly #show: (rows: Rows, version: number) => void;
  readonly #cache = new Map<string, Map<number, readonly Line[] | null>>();
  readonly #shown = new Set<number>();
  #worker: Worker | undefined;
  #options: LayoutOptions | undefined;
  #key = '';
  #version = 0;
  #job: Job | undefined;
  #stopped = false;

  constructor(
    texts: readonly string[],
    viewport: () => Viewport,
    show: (rows: Rows, version: number) => void
  ) {
    this.#texts = texts;
    this.#lengths = texts.map((text) => text.length);
    this.#viewport = viewport;
    this.#show = show;
  }

  fit(options: LayoutOptions): void {
    const key = keyOf(options);
    if (key === this.#key) return;
    this.#options = options;
    this.#key = key;
    this.#version += 1;
    this.#shown.clear();
    this.#pump();
  }

  stop(): void {
    this.#stopped = true;
    this.#worker?.terminate();
  }

  #cacheFor(key: string) {
    let entries = this.#cache.get(key);
    if (entries === undefined) {
      entries = new Map();
      this.#cache.set(key, entries);
      const [oldest] = this.#cache.keys();
      if (this.#cache.size > CACHED_WIDTHS && oldest !== undefined)
        this.#cache.delete(oldest);
    }
    return entries;
  }

  #startWorker() {
    const worker = spare ?? spawn();
    spare = undefined;
    started = true;
    worker.addEventListener('message', (event: MessageEvent<LayoutResponse>) =>
      this.#finish(event.data)
    );
    worker.addEventListener('error', () => {
      this.stop();
      this.#show(
        new Map(this.#texts.map((_, index) => [index, null])),
        this.#version
      );
    });
    return worker;
  }

  #pump() {
    if (this.#stopped || this.#job !== undefined || !this.#options) return;
    const batch = nextBatch(this.#lengths, this.#viewport(), (index) =>
      this.#shown.has(index)
    );
    if (batch === undefined) return;
    const key = this.#key;
    const cached = this.#cacheFor(key);
    const missing = batch.indices.filter((index) => !cached.has(index));
    if (missing.length === 0) {
      this.#settle({ key, indices: batch.indices, near: batch.near });
      return;
    }
    this.#job = { key, indices: missing, near: batch.near };
    this.#worker ??= this.#startWorker();
    const request: LayoutRequest = {
      texts: missing.map((index) => this.#texts[index]!),
      options: this.#options
    };
    this.#worker.postMessage(request);
  }

  #finish(response: LayoutResponse) {
    const job = this.#job;
    if (job === undefined) return;
    this.#job = undefined;
    const entries = this.#cache.get(job.key);
    job.indices.forEach((index, at) =>
      entries?.set(index, response[at] ?? null)
    );
    this.#settle(job);
  }

  #settle(job: Job) {
    const apply = () => {
      if (this.#stopped) return;
      if (job.key === this.#key) this.#apply(job.indices);
      this.#pump();
    };
    if (job.near) apply();
    else {
      this.#job = job;
      whenIdle(() => {
        this.#job = undefined;
        apply();
      });
    }
  }

  #apply(indices: readonly number[]) {
    const entries = this.#cache.get(this.#key);
    const rows = new Map<number, readonly Line[] | null>();
    for (const index of indices) {
      this.#shown.add(index);
      rows.set(index, entries?.get(index) ?? null);
    }
    this.#show(rows, this.#version);
  }
}
