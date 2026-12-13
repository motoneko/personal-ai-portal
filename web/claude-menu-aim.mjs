// Preserve the active submenu while the pointer travels through its safe cone.
// Mirroring the near edge also supports menus that open to the left.
export function inMenuCone(origin, point, rect, side) {
  if (!origin || !point || !rect) return false;
  const edge = side === "left" ? rect.right : rect.left;
  const direction = side === "left" ? -1 : 1;
  if ((point.x - origin.x) * direction < 2 || (edge - point.x) * direction < -4)
    return false;
  const top = { x: edge, y: rect.top - 10 },
    bottom = { x: edge, y: rect.bottom + 10 };
  const cross = (a, b, p) =>
    (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
  const values = [
    cross(origin, top, point),
    cross(top, bottom, point),
    cross(bottom, origin, point),
  ];
  return values.every((v) => v >= 0) || values.every((v) => v <= 0);
}
