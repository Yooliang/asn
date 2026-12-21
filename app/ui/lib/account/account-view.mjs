import { getLocal, setLocal } from '../settings/local-prefs.mjs'

const VIEW_KEY = 'asnAccountView'

export const ACCOUNT_VIEWS = Object.freeze(['list', 'wall'])
export const ACCOUNT_VIEW_TEXT = Object.freeze({ group: '帳號檢視', list: '列表', wall: '額度牆' })

export const readAccountView = () => (getLocal(VIEW_KEY) === 'wall' ? 'wall' : 'list')

let shared = null

export function accountViewState() {
  if (!shared) shared = globalThis.Vue.reactive({ value: readAccountView() })
  return shared
}

export function pickAccountView(view) {
  const next = view === 'wall' ? 'wall' : 'list'
  accountViewState().value = next
  setLocal(VIEW_KEY, next)
}
