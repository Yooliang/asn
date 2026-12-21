const FIRST_PATCH = Object.freeze({ '0.1': 2, '0.2': 0, '0.3': 0 })

export function minorsWithGaps(versions) {
  const byMinor = new Map()
  for (const v of versions) {
    const [a, b, c] = v.split('.').map(Number)
    const key = `${a}.${b}`
    byMinor.set(key, [...(byMinor.get(key) ?? []), c])
  }
  return [...byMinor]
    .filter(([key, patches]) => {
      const first = FIRST_PATCH[key] ?? Math.min(patches.at(-1), 1)
      return patches.join() !== Array.from({ length: patches[0] - first + 1 }, (_, i) => patches[0] - i).join()
    })
    .map(([key]) => key)
}
