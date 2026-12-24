import { t } from '../i18n/t.mjs'
// 進度類事件的訂閱（#2038 PR-2）：更新下載（電腦）與語音辨識引擎下載。
// 全部從事件中心（hub）訂閱，回傳取消函式；事件內容（payload）由 hub 直接交給函式。

/** 電腦版「更新下載進度」：收到就套用到更新狀態（withProgress 只在 installing 階段才會改）。 */
export const watchUpdateProgress = (hub, { getUpd, setUpd, withProgress }) =>
  hub.subscribe('update-progress', p => setUpd(withProgress(getUpd(), p)))

const MB = n => `${Math.round(n / 1048576)} MB`

/** 語音辨識引擎／模型下載進度 → 提示文字（空字串＝下載完了，不用再顯示）。 */
export const sttProgressText = p => {
  if (p?.stage === 'done') return ''
  const what = p?.stage === 'engine' ? t('stt_download.engine') : t('stt_download.model')
  return p?.total ? t('stt_download.progress_total', { what, done: MB(p.done), total: MB(p.total) }) : t('stt_download.progress', { what, done: MB(p?.done) })
}
