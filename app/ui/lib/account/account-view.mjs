import { t } from '../i18n/t.mjs'
import { getLocal, setLocal } from '../settings/local-prefs.mjs'

const VIEW_KEY = 'asnAccountView'

export const ACCOUNT_VIEWS = Object.freeze(['list', 'wall'])
export const ACCOUNT_VIEW_TEXT = Object.freeze({
  get group() { return t('account_view.group') },
  get list() { return t('account_view.list') },
  get wall() { return t('quota_wall.group') },
})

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
