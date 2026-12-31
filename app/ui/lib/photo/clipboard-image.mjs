export const emptyPaste = data => Boolean(data) && !data.types?.length

export async function clipboardImage(clip = globalThis.navigator?.clipboard) {
  if (typeof clip?.read !== 'function') return null
  for (const item of await clip.read()) {
    const type = item.types.find(t => /^image\//.test(t))
    if (type) return item.getType(type)
  }
  return null
}
