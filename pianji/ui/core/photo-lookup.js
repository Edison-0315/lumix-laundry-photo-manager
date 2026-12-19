/** Chat text stays in this dialog. Numeric tokens are camera frame suffixes. */
export function findNumbers(text, photos, activity = null) {
  const names = new Map(), suffixes = new Map();
  const normalize = value => value.normalize('NFKC').toLowerCase();
  function put(index, key, p) {
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(p);
  }
  for (const p of photos) {
    if (activity && p.activity_id !== activity) continue;
    const stem = normalize(p.stem);
    put(names, stem, p);
    const digits = stem.match(/\d+$/)?.[0] || '';
    for (let length = 4; length <= Math.min(8, digits.length); length++)
      put(suffixes, digits.slice(-length), p);
  }
  const input = text.normalize('NFKC')
    .replace(/(?:19|20)\d\d[-./年]\d{1,2}[-./月]\d{1,2}日?/g, ' ')
    .replace(/\d{1,2}:\d{2}(?::\d{2})?/g, ' ');
  const rows = [], seen = new Set();
  const tokens = /([\p{L}0-9_-]{1,255})\.(?:jpe?g|rw2|arw|cr[23]|dng|nef|orf|raf|png|tiff?|psd|psb)\b|[A-Za-z_][A-Za-z0-9_-]*|\d+/giu;
  for (const [raw, file] of input.matchAll(tokens)) {
    let token=file || raw;
    if (file && !names.has(normalize(file))) token=file.match(/[a-z_][a-z0-9_-]*\d{4,}$/i)?.[0] || file;
    if (!file && !/\d{4}/.test(token)) continue;
    const key = normalize(token);
    const numeric = !file && /^\d+$/.test(token);
    if (seen.has(key) || (numeric && (key.length < 4 || key.length > 8))) continue;
    seen.add(key);
    rows.push({token, photos: (numeric ? suffixes : names).get(key) || []});
  }
  return rows;
}
