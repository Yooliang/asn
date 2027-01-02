import { NONE_TEXT, PENDING_TEXT } from './remote-models.mjs'
import { CLAUDE_ALIAS_MODELS, MODEL_CATALOG, launchModelChoices } from './model-catalog.mjs'
import { t } from '../i18n/t.mjs'
import { localProfileEngine } from '../partner/partner-launch-ui.mjs'

const VENDORS_BEFORE_REPORT = Object.freeze(['claude', 'gemini'])

const LIST_LABELS = { gemini: 'Gemini', codex: 'Codex', grok: 'Grok', minimax: 'MiniMax Code', muse: 'Muse Code' }

export const LAUNCH_MODEL_RULES = Object.freeze({
  vendorLabel: v => LIST_LABELS[v] ?? v,
})

export const remoteModelVendors = launcher => {
  if (launcher?.launch_model !== true) return []
  return Array.isArray(launcher.launch_model_vendors) ? launcher.launch_model_vendors : VENDORS_BEFORE_REPORT
}

export function ownProgramOf(launcher, vendor) {
  const profile = MODEL_CATALOG.find(m => m.id === vendor)?.profileId ?? vendor
  const own = (Array.isArray(launcher?.profiles) ? launcher.profiles : []).find(p => p?.id === profile && p.mode === 'background')
  return own ? { installed: true, login: ['in', 'out'].includes(own.login) ? own.login : 'unknown' } : { installed: false, login: 'unknown' }
}

export function remoteLaunchModelChoice(launcher, row, run) {
  const taken = remoteModelVendors(launcher).includes(row?.id)
  const c = launchModelChoices(row?.id, run, { engine: localProfileEngine(row?.profileId, launcher) })
  return !c.show || taken ? c : { show: false, kind: '', vendor: '', models: [], note: Array.isArray(launcher?.launch_model_vendors) ? t('launch.model_not_taken') : NONE_TEXT }
}

export function launchModelView(choice, view) {
  if (choice?.kind !== 'list') return { ...choice, canRetry: false, retryLabel: '', hint: '' }
  return {
    ...choice,
    models: view?.models ?? [],
    note: view?.note ?? PENDING_TEXT,
    hint: view?.hint ?? '',
    canRetry: Boolean(view?.canRetry) && !view?.loading,
    retryLabel: view?.retryLabel || '',
  }
}

/** 使用者選的型號，必須還在目前的清單裡才算數（清單換了、換了廠牌都不能偷帶舊的）；不在就回空字串＝不指定 */
export const pickedModel = (view, picked) => (view?.show && Array.isArray(view.models) && view.models.some(m => m.id === picked) ? picked : '')

/**
 * 型號下拉不顯示時（那台的旗標沒了、換成不能帶型號的開法或廠牌）要把選擇一起清掉：下拉看不到，留著的選擇就會讓送出一直被擋、又沒有地方重選。
 * 下拉還在就原樣回傳（清單裡還在不在由 pickedModel 另外檢查）。畫面用 watch 在 view.show 變 false 時套用。
 */
export const pickKeptWhenShown = (view, picked) => (view?.show ? picked : '')

/**
 * 那台回報的實際型號（model_used）→ 畫面上的顯示名：用那台摘要裡的清單（launcher.models）查 name，Claude 的別名用別名名稱；
 * 查不到就顯示代號本身，並把代號寫進 console 一行（給排查的人，畫面上只看到代號）。空的就回空字串。
 */
export function usedModelLabel(launcher, id) {
  const code = typeof id === 'string' ? id.trim() : ''
  if (!code) return ''
  for (const v of Array.isArray(launcher?.models) ? launcher.models : []) {
    const hit = (Array.isArray(v?.models) ? v.models : []).find(m => m?.id === code && typeof m.name === 'string' && m.name.trim())
    if (hit) return hit.name.trim()
  }
  const alias = CLAUDE_ALIAS_MODELS.find(m => m.id === code)
  if (alias) return alias.label
  console.info('[ASN] 那台回報的型號在清單裡查不到顯示名，改顯示代號', code)
  return code
}
