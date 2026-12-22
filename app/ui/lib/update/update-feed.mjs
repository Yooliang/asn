const VERSION_RE = /^\d+\.\d+\.\d+$/

export const normalizeUpdateFeed = raw =>
  raw && typeof raw === 'object' && typeof raw.version === 'string' && VERSION_RE.test(raw.version)
    ? { version: raw.version, linux: raw.linux === true }
    : null

export function createUpdateFeed(read, releases, skip = () => false) {
  const { ref, watch } = globalThis.Vue
  const feed = ref(null)
  let asked = 0
  const reload = async () => {
    if (skip()) return
    const n = ++asked
    let next = null
    try {
      next = normalizeUpdateFeed(await read())
    } catch (e) {
      console.warn('[ASN] 更新器的版本讀不到，只看版本紀錄', e)
    }
    if (n === asked) feed.value = next
  }
  watch([() => releases.loadedAt, () => releases.failedAt], () => void reload(), { immediate: true })
  return feed
}
