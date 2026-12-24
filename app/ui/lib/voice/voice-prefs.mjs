import { t } from '../i18n/t.mjs'
export const STT_LANGS = ['zh', 'auto', 'en']
export const STT_LANG_LABEL = { get zh() { return t('voice_prefs.zh') }, get auto() { return t('voice_prefs.auto') }, get en() { return t('voice_prefs.en') } }
export const PHONE_STT_LANGS = ['zh', 'en']
export const PHONE_STT_LANG_LABEL = { get zh() { return t('voice_prefs.zh_tw') }, get en() { return t('voice_prefs.en') } }
export const phoneSttLangTag = lang => (lang === 'en' ? 'en-US' : 'zh-TW')
export const STT_MODELS = ['small', 'base']
export const STT_MODEL_LABEL = { get small() { return t('voice_prefs.accurate') }, get base() { return t('voice_prefs.fast') } }
export const AUTO_CHOICES = ['off', 'on']
export const AUTO_LABEL = { get off() { return t('notice_prefs.level_off') }, get on() { return t('voice_prefs.on') } }

export const DEFAULT_CFG = Object.freeze({ tts_voice: '', tts_auto: false, stt_lang: 'zh', stt_model: 'small' })

/** 讀回的設定：每個欄位各自驗證，壞值退回預設 */
export function normalizeCfg(c) {
  const o = c && typeof c === 'object' ? c : {}
  return {
    tts_voice: typeof o.tts_voice === 'string' ? o.tts_voice : DEFAULT_CFG.tts_voice,
    tts_auto: o.tts_auto === true,
    stt_lang: STT_LANGS.includes(o.stt_lang) ? o.stt_lang : DEFAULT_CFG.stt_lang,
    stt_model: STT_MODELS.includes(o.stt_model) ? o.stt_model : DEFAULT_CFG.stt_model,
  }
}

export async function saveVoicePatch(api, patch) {
  const next = normalizeCfg({ ...await api.cfgGet(), ...patch })
  await api.cfgSet(next)
  return next
}

export const keepsVoiceCfg = caps => caps?.readAloud === true && caps?.shellVoice !== true

export const shouldAutoSpeak = (notify, cfg, myStatus) => notify?.kind === 'msg' && cfg?.tts_auto === true && myStatus !== 'busy' && !!String(notify.line ?? '').trim()

export function sttStatusText(st) {
  if (!st) return ''
  if (st.installing) return t('voice_prefs.downloading')
  if (st.ready) return t('voice_prefs.ready')
  if (st.engine) return t('voice_prefs.need_model')
  return t('voice_prefs.not_yet')
}
