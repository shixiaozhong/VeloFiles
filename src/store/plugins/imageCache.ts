/** Grid and Details share a small cache separate from full-size Quick Look results. */
export interface ImageRequest {
  key: string;
  pluginId: string;
  details: boolean;
  transient?: boolean;
  load(): Promise<string>;
}

type Listener = (url: string) => void;
interface Job {
  request: ImageRequest;
  listeners: Set<Listener>;
  speculative: boolean;
}

const cache = new Map<string, { pluginId: string; url: string; bytes: number }>();
const jobs = new Map<string, Job>();
let cacheBytes = 0;
let running = false;

function drop(key: string) {
  cacheBytes -= cache.get(key)?.bytes ?? 0;
  cache.delete(key);
}

export function clearImageRequests(pluginId?: string) {
  for (const [key, hit] of cache) {
    if (!pluginId || hit.pluginId === pluginId) drop(key);
  }
  for (const [key, job] of jobs) {
    if (pluginId ? job.request.pluginId === pluginId : job.speculative) jobs.delete(key);
  }
}

export function storeImage(request: ImageRequest, url: string) {
  if (request.transient) return;
  const { key, pluginId } = request;
  drop(key);
  const bytes = 2 * (key.length + url.length);
  cache.set(key, { pluginId, url, bytes });
  cacheBytes += bytes;
  while (cache.size > 240 || cacheBytes > 32 * 1024 * 1024) {
    drop(cache.keys().next().value!);
  }
}

// A single automatic read at a time keeps scrolling from flooding the shared preview worker.
// Details takes precedence over visible tiles, followed by a short lookahead.
async function pump() {
  if (running) return;
  running = true;
  try {
    while (jobs.size) {
      let next: Job | undefined;
      for (const job of jobs.values()) {
        if (job.request.details) { next = job; break; }
        if (!next || (next.speculative && !job.speculative)) next = job;
      }
      if (!next) break;
      const { request, listeners } = next;
      const url = await request.load().catch(() => "");
      if (jobs.get(request.key) !== next) continue;
      jobs.delete(request.key);
      storeImage(request, url);
      for (const notify of listeners) notify(url);
    }
  } finally {
    running = false;
  }
}

/** Without a listener the request is speculative. Recycled cells release their queued reads. */
export function requestImage(request: ImageRequest, listener?: Listener) {
  const { key } = request;
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    listener?.(hit.url);
    return;
  }
  let job = jobs.get(key);
  if (!job) {
    if (!listener && jobs.size >= 8) return;
    job = { request, listeners: new Set(), speculative: !listener };
    jobs.set(key, job);
  }
  if (listener) {
    job.speculative = false;
    job.listeners.add(listener);
  }
  void pump();
  if (listener) return () => {
    job.listeners.delete(listener);
    if (!job.listeners.size && jobs.get(key) === job) jobs.delete(key);
  };
}
