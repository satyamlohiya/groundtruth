/**
 * Dev-only main-thread profiler: `prof('name', () => work())` adds the time to
 * `window.__groundtruth.prof` (total / count / max ms per name). A no-op wrapper in production.
 */
type Row = { total: number; count: number; max: number };
const rows: Record<string, Row> = {};
const enabled = typeof window !== 'undefined' && process.env.NODE_ENV !== 'production';
if (enabled) (window as unknown as { __prof: Record<string, Row> }).__prof = rows;

export function prof<T>(name: string, fn: () => T): T {
  if (!enabled) return fn();
  const t = performance.now();
  try {
    return fn();
  } finally {
    const ms = performance.now() - t;
    const r = (rows[name] ??= { total: 0, count: 0, max: 0 });
    r.total += ms;
    r.count++;
    r.max = Math.max(r.max, ms);
  }
}
