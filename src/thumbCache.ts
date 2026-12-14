import { RecordingItem, getThumbnail } from "./api";

const cache = new Map<string, string>();
const pending = new Map<string, Promise<string>>();

export function thumbCacheKey(item: RecordingItem): string {
  return `${item.path}:${item.mtime}:${item.size_bytes}:${item.thumb_version ?? 0}:v2_640`;
}

export function invalidateThumbnailForPath(path: string): void {
  const prefix = `${path}:`;
  for (const key of Array.from(cache.keys())) {
    if (key.startsWith(prefix)) {
      cache.delete(key);
    }
  }
  for (const key of Array.from(pending.keys())) {
    if (key.startsWith(prefix)) {
      pending.delete(key);
    }
  }
}

export function getCachedThumbnail(item: RecordingItem): string | undefined {
  return cache.get(thumbCacheKey(item));
}

export function snapshotThumbnailCache(items: RecordingItem[]): Record<string, string> {
  const valid = new Set(items.map(thumbCacheKey));
  for (const key of Array.from(cache.keys())) {
    if (!valid.has(key)) {
      cache.delete(key);
    }
  }
  const out: Record<string, string> = {};
  for (const item of items) {
    const k = thumbCacheKey(item);
    const hit = cache.get(k);
    if (hit) out[k] = hit;
  }
  return out;
}

export function requestThumbnail(item: RecordingItem): Promise<string> {
  const key = thumbCacheKey(item);
  const hit = cache.get(key);
  if (hit) return Promise.resolve(hit);
  const existing = pending.get(key);
  if (existing) return existing;
  const req = getThumbnail(item.path)
    .then((url) => {
      if (url) cache.set(key, url);
      return url;
    })
    .catch(() => "")
    .finally(() => pending.delete(key));
  pending.set(key, req);
  return req;
}
