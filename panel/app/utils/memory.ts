// Memory sizes as typed into the panel ("512M", "2g", "1536 MB") – the node accepts the same forms (cloud.ts normalizeMemory).

/** "-Xmx" form ("512M", "2G") or null when it is not a whole number of MB/GB of at least 128M. */
export function normalizeMemory (v: unknown): string | null {
  const m = /^\s*(\d{1,6})\s*([MG])B?\s*$/i.exec(String(v ?? ''))
  if (!m) return null
  const n = Number(m[1])
  const unit = m[2]!.toUpperCase()
  return (unit === 'G' ? n * 1024 : n) >= 128 ? `${n}${unit}` : null
}

/** true when the value cannot be used as memory size. */
export function memoryProblem (v: unknown): boolean {
  return normalizeMemory(v) === null
}
