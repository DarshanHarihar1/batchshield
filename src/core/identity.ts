/// <reference types="node" />
// Canonical JSON and content hashes. node:crypto is allowed in this file only.
import { createHash } from 'node:crypto';

/** JSON with object keys sorted recursively. Arrays keep order. Undefined object props are dropped. */
export function canonicalJson(v: unknown): string {
  const json = JSON.stringify(canonicalize(v));
  return json === undefined ? 'null' : json;
}

export function hashId(...parts: unknown[]): string {
  return createHash('sha256').update(canonicalJson(parts), 'utf8').digest('hex');
}

function canonicalize(v: unknown): unknown {
  if (v === undefined) return null;
  if (v === null || typeof v !== 'object') {
    if (typeof v === 'bigint' || typeof v === 'function' || typeof v === 'symbol') return null;
    return v;
  }
  if (Array.isArray(v)) return v.map(item => canonicalize(item));
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(v).sort()) {
    const child = (v as Record<string, unknown>)[key];
    if (child === undefined) continue;
    out[key] = canonicalize(child);
  }
  return out;
}
