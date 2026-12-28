// 手機（Play 安裝）的新版提示：版本紀錄裡「Play 上已經有」的最新版本，比自己新才算有新版。
// 官網先發、Play 還沒上的版本不算；資料讀不到、空、沒有任何一版標 Play → 一律當沒新版（不亮、不報錯）。純邏輯，node 與瀏覽器都能跑。
import { compareVersions } from './update.mjs'
import { latestVersionOn } from './releases.mjs'

export const PLAY_PLATFORM = 'Play'
export const PLAY_PACKAGE = 'tw.yooliang.asn'
export const PLAY_WEB_URL = `https://play.google.com/store/apps/details?id=${PLAY_PACKAGE}`
export const PLAY_BUTTON_LABEL = '到 Play 商店更新'
export const PLAY_LATEST_TEXT = '已是最新版本'
export const PLAY_UNKNOWN_TEXT = '暫時查不到有沒有新版'
export const PLAY_CHECKING_TEXT = '正在看有沒有新版…'
export const playNewText = v => `有新版本 ${v}`

export const latestPlayVersion = entries => latestVersionOn(entries, PLAY_PLATFORM)

export function playUpdateVersion(rel, current) {
  if (rel?.phase !== 'ok') return ''
  const v = latestPlayVersion(rel.entries)
  return v && compareVersions(v, current) === 1 ? v : ''
}

export function playUpdateView(rel, current) {
  if (rel?.phase === 'loading') return { kind: 'checking' }
  if (rel?.phase !== 'ok') return { kind: 'unknown' }
  const nv = playUpdateVersion(rel, current)
  if (nv) return { kind: 'new', version: nv }
  return latestPlayVersion(rel.entries) ? { kind: 'latest' } : { kind: 'unknown' }
}

const PLAY_TEXT = Object.freeze({ latest: PLAY_LATEST_TEXT, checking: PLAY_CHECKING_TEXT })
export const playUpdateSummary = view => (view?.kind === 'new' && view.version ? playNewText(view.version) : PLAY_TEXT[view?.kind] ?? PLAY_UNKNOWN_TEXT)

export async function openPlayStore(open) {
  try { await open(PLAY_WEB_URL); return true } catch { return false }
}
