import { api } from './api.js';

const inflight = new Map();
const thumbCache = new Map();
const largeCache = new Map();
const THUMB_LIMIT = 640;
const LARGE_LIMIT = 20;
let activeScanId = null;

function isThumbKind(kind) {
  return kind === 'thumb' || kind === 'export-thumb';
}

function poolFor(kind) {
  return isThumbKind(kind) ? thumbCache : largeCache;
}

function limitFor(kind) {
  return isThumbKind(kind) ? THUMB_LIMIT : LARGE_LIMIT;
}

function touch(pool, key, value, limit) {
  if (pool.has(key)) pool.delete(key);
  pool.set(key, value);
  while (pool.size > limit) pool.delete(pool.keys().next().value);
}

function pruneObsoleteScan(scanId) {
  if (!scanId || scanId === activeScanId) return;
  activeScanId = scanId;
  for (const map of [inflight, thumbCache, largeCache]) {
    for (const key of map.keys()) {
      const parsed = JSON.parse(key);
      if (parsed[0] !== null && parsed[0] !== scanId) map.delete(key);
    }
  }
}

export function getCachedPreview(photo, kind, scanId = null) {
  if (scanId) pruneObsoleteScan(scanId);
  const key = JSON.stringify([scanId, photo.id, kind]);
  const pool = poolFor(kind);
  if (!pool.has(key)) return null;
  const hit = pool.get(key);
  touch(pool, key, hit, limitFor(kind));
  return hit;
}

export function preview(photo, kind, scanId = null, { preferCache = false } = {}) {
  if (scanId) pruneObsoleteScan(scanId);
  const key = JSON.stringify([scanId, photo.id, kind]);
  // Read-only SD scans and explicit grid/preload preferCache calls can serve bounded
  // memory hits directly; explicit library inspect/viewer-open calls revalidate mtime/size.
  if (preferCache || scanId !== null) {
    const pool = poolFor(kind);
    if (pool.has(key)) {
      const hit = pool.get(key);
      touch(pool, key, hit, limitFor(kind));
      return Promise.resolve(hit);
    }
  }
  if (inflight.has(key)) return inflight.get(key);
  const request = api('get_preview', photo.id, kind, scanId)
    .then(result => {
      if (result?.url && !result.error) {
        touch(poolFor(kind), key, result, limitFor(kind));
      }
      return result;
    })
    .finally(() => {
      if (inflight.get(key) === request) inflight.delete(key);
    });
  inflight.set(key, request);
  if (inflight.size > 128) inflight.delete(inflight.keys().next().value);
  return request;
}

export function invalidateLibraryPreviews() {
  for (const map of [inflight, thumbCache, largeCache]) {
    for (const key of map.keys()) {
      if (JSON.parse(key)[0] === null) map.delete(key);
    }
  }
}
