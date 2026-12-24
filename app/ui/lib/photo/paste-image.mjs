const IMAGE_NAME = /^[^\n]+\.(?:png|jpe?g|gif|webp|heic|heif|bmp|tiff?|svg|avif)$/i
const LONE_URL = /^(?:https?|file|data|blob):\S+$/i

const onlyNamesImage = (text, name) => text === name || IMAGE_NAME.test(text) || LONE_URL.test(text)

export function pastedImage(data) {
  const item = [...(data?.items ?? [])].find(i => i.kind === 'file' && /^image\//.test(i.type))
  const file = item?.getAsFile() ?? null
  if (!file) return null
  const text = String(data.getData?.('text/plain') ?? '').trim()
  return text && !onlyNamesImage(text, file.name) ? null : file
}
