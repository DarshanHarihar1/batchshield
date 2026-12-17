// Forge KVS: key length 500, charset below, value 240 KiB.
// https://developer.atlassian.com/platform/forge/limits-kvs-ce/

const KEY_MAX = 500;
const VALUE_MAX = 240 * 1024;
const KEY_RE = /^(?!\s+$)[a-zA-Z0-9:._\s\-#]+$/;

/** A sentence when Forge would reject the key or the JSON value. Undefined when the pair can be stored. */
export function storageProblem(key: string, value: unknown): string | undefined {
  if (key.length === 0 || key.length > KEY_MAX || !KEY_RE.test(key)) {
    return `Storage key is not allowed (${key.length} characters)`;
  }
  let encoded: string;
  try {
    encoded = JSON.stringify(value) ?? '';
  } catch {
    return 'This record cannot be stored';
  }
  const bytes = Buffer.byteLength(encoded, 'utf8');
  if (bytes > VALUE_MAX) return `This record is too large to store (${bytes} bytes; the limit is ${VALUE_MAX})`;
  return undefined;
}
