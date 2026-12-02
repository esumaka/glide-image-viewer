/** Visible bounds are the intersection of the two fixed rounded windows. */
export function filmstripBounds(node) {
  if (!node) return null;
  const outer = node.getBoundingClientRect();
  const inner = node.matches(".glide-filmstrip-item")
    ? (node.querySelector(".glide-filmstrip-window")?.getBoundingClientRect() ??
      outer)
    : outer;
  const left = Math.max(outer.left, inner.left);
  const right = Math.min(outer.right, inner.right);
  return {
    x: left,
    y: outer.y,
    width: right - left,
    height: outer.height,
    left,
    right,
    top: outer.top,
    bottom: outer.bottom,
  };
}
