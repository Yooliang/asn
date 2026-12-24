export const LANGS = ['zh-Hant', 'en']
export const DEFAULT_LANG = 'zh-Hant'

let cell = { value: DEFAULT_LANG }
let linked = false
const state = () => {
  if (!linked && globalThis.Vue) {
    cell = globalThis.Vue.ref(cell.value)
    linked = true
  }
  return cell
}

export const currentLang = () => state().value
export function setLang(lang) {
  if (LANGS.includes(lang)) state().value = lang
}
