export function parseUrl(text) {
  try { return new URL(text) } catch { return null }
}
