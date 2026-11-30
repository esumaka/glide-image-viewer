export function browsingWindow(
  position: number,
  total: number,
  radius: number,
) {
  if (total < 1 || position < 1 || position > total) return [];
  const positions = new Set<number>([position]);
  for (
    let distance = 1;
    distance <= radius && positions.size < total;
    distance++
  ) {
    positions.add(((position - 1 + distance) % total) + 1);
    positions.add(((((position - 1 - distance) % total) + total) % total) + 1);
  }
  return [...positions];
}
