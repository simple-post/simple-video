// Nearest seed in squared Euclidean distance. First solve each column,
// then take the lower envelope of parabolas along each row. O(width * height).
function nearest(seeds: Uint8Array, width: number) {
  const vertical = new Int32Array(seeds.length).fill(-1);
  for (let i = 0; i < seeds.length; i++) {
    if (seeds[i]) vertical[i] = i;
    else if (i >= width) vertical[i] = vertical[i - width]!;
  }
  for (let i = seeds.length - width - 1; i >= 0; i--) {
    const below = vertical[i + width]!,
      above = vertical[i]!;
    if (below >= 0 && (above < 0 || below - i < i - above)) vertical[i] = below;
  }
  const result = new Int32Array(seeds.length).fill(-1);
  const columns = new Int32Array(width),
    starts = new Float64Array(width);
  for (let row = 0; row < seeds.length; row += width) {
    const cost = (x: number) =>
      x * x + ((vertical[row + x]! - row - x) / width) ** 2;
    let last = -1;
    for (let x = 0; x < width; x++) {
      if (vertical[row + x]! < 0) continue;
      let start = -Infinity;
      while (last >= 0) {
        const prev = columns[last]!;
        start = (cost(x) - cost(prev)) / (2 * (x - prev));
        if (start > starts[last]!) break;
        last--;
      }
      columns[++last] = x;
      starts[last] = start;
    }
    if (last < 0) continue;
    let k = 0;
    for (let x = 0; x < width; x++) {
      while (k < last && starts[k + 1]! < x) k++;
      result[row + x] = vertical[row + columns[k]!]!;
    }
  }
  return result;
}

// Discard mixed depths within six pixels of the silhouette. Use the
// untrimmed layer when there is no interior (e.g. a thin foreground).
export function interiorDepth(
  depth: Buffer,
  alpha: Buffer,
  width: number,
  foreground: boolean,
) {
  const outside = Uint8Array.from(alpha, (a) => Number(a > 127 !== foreground));
  const edge = nearest(outside, width);
  const core = outside.map((external, i) => {
    const j = edge[i]!;
    if (external) return 0;
    if (j < 0) return 1;
    const dx = (i % width) - (j % width),
      dy = Math.floor(i / width) - Math.floor(j / width);
    return Number(dx * dx + dy * dy > 36);
  });
  const source = nearest(
    core.includes(1) ? core : outside.map((x) => 1 - x),
    width,
  );
  return Buffer.from(source.map((j, i) => depth[j < 0 ? i : j]!));
}
