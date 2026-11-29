/** Deep copy that also works for Vue reactive proxies (structuredClone does not). */
export function clone<T> (v: T): T {
  return v === undefined ? v : JSON.parse(JSON.stringify(v))
}
