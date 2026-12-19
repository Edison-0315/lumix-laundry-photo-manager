/** Bound DOM work per task; newer renders cancel unfinished construction. */
export function appendGalleryBatches(iterator, { total, isCurrent, append, done, frameBatched = false }) {
  // During the ~260ms sidebar glass highlight travel, keep frames ultra-light
  // after committing the initial visible viewport (<=12 cards), then rapidly
  // stream below-the-fold content-visibility:auto cards.
  const paintUntil = frameBatched ? performance.now() + 260 : 0;
  let first = true;
  function batch() {
    if (!isCurrent()) return;
    const nodes = [],
      start = performance.now();
    const pacing = start < paintUntil;
    const smallGallery = !pacing && total <= 64;
    const limit = first ? (frameBatched ? 12 : smallGallery ? 64 : 24) : pacing ? 12 : smallGallery ? 64 : 96;
    const minimum = first ? (frameBatched ? 8 : 16) : pacing ? 6 : 48;
    const budget = pacing ? 2.2 : 6;
    while (nodes.length < limit && (smallGallery || nodes.length < minimum || performance.now() - start < budget)) {
      const next = iterator.next();
      if (next.done) {
        if (nodes.length) append(nodes);
        done();
        return;
      }
      nodes.push(next.value);
    }
    if (nodes.length) append(nodes);
    first = false;
    if (performance.now() < paintUntil) {
      requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(batch, 0)));
    } else if (globalThis.scheduler?.postTask) {
      scheduler.postTask(batch, { priority: 'user-visible' });
    } else {
      setTimeout(batch, 0);
    }
  }
  batch();
}
