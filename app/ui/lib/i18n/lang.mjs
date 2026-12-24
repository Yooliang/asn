export const LANGS = ['zh-Hant', 'en']
export const DEFAULT_LANG = 'zh-Hant'

let cell = { value: DEFAULT_LANG }
let linked = false
let followed = null
const followPage = () => {
  const root = globalThis.document?.documentElement
  if (!root || followed === root) return
  followed = root
  const read = () => { if (LANGS.includes(root.lang) && cell.value !== root.lang) cell.value = root.lang }
  read()
  if (globalThis.MutationObserver) new globalThis.MutationObserver(read).observe(root, { attributes: true, attributeFilter: ['lang'] })
}
const state = () => {
  if (!linked && globalThis.Vue) {
    cell = globalThis.Vue.ref(cell.value)
    linked = true
  }
  followPage()
  return cell
}

export const currentLang = () => state().value
export function setLang(lang) {
  if (LANGS.includes(lang)) state().value = lang
}
