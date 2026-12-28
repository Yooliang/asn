const IMAGE_NAME = /^[^\n]+\.(?:png|jpe?g|gif|webp|heic|heif|bmp|tiff?|svg|avif)$/i
const LONE_URL = /^(?:https?|file|data|blob):\S+$/i

const onlyNamesFiles = (text, names) => LONE_URL.test(text) || text.split(/\r?\n/).every(line => names.includes(line) || IMAGE_NAME.test(line))

export function pastedFiles(data) {
  const files = [...(data?.items ?? [])].filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean)
  if (!files.some(f => /^image\//.test(f.type))) return []
  const text = String(data.getData?.('text/plain') ?? '').trim()
  return text && !onlyNamesFiles(text, files.map(f => f.name)) ? [] : files
}
