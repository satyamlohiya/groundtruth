/**
 * Generated meshes cached on the map tile they come from (roads, areas, terrain, each cell's
 * buildings near / far). A tile that's shown again (walking back into range, a cell switching detail
 * back and forth, a remount) reuses them instead of rebuilding: rebuilding is tens of ms per tile on
 * the main thread. The cache lives as long as the tile object (the streamer keeps recently unloaded
 * tiles), so dropped tiles free their meshes with them.
 *
 * Views still dispose() geometries when they unmount: that frees the GPU buffers only; the vertex data
 * stays here and is uploaded again if the geometry is drawn again.
 */
const memo = new WeakMap<object, Map<string, unknown>>();

export function chunkMemo<T>(owner: object, key: string, build: () => T): T {
  let m = memo.get(owner);
  if (!m) memo.set(owner, (m = new Map()));
  if (m.has(key)) return m.get(key) as T;
  const v = build();
  m.set(key, v);
  return v;
}
