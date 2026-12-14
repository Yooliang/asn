// 自動發佈沒事做的那一輪，把剛發完的版本在官網版本紀錄的「平台」補齊（#2726：沒標 Play，手機更新頁不亮「有新版本」）。
// 平台怎麼判定、怎麼合併沿用 site_record_platforms.mjs（只加不減）；這裡只決定「何時叫、叫幾次」：
//   只看自動發佈最新發成電腦版的那一版、而且是 24 小時內的（舊版補了沒有作用，不回頭寫）；三個平台齊了就記下、不再看；
//   兩次查詢至少隔 15 分鐘；有新平台才寫、同一版最多寫 4 次（含失敗）；出任何錯都不影響發版。
import { gatherFacts, planPlatforms, mergePlatforms, PLATFORM_ORDER, realReadPlatforms } from './site_record_platforms.mjs'
import { compareVersions } from './auto_publish_core.mjs'
import { asnCliFail } from './asn_cli.mjs'

export { realReadPlatforms }
export const WINDOW_MS = 24 * 60 * 60 * 1000
export const GAP_MS = 15 * 60 * 1000
export const MAX_WRITES = 4
export const FAILED_CAUSE = 'platforms-failed'
export const FAILED_MESSAGE = '官網版本紀錄的平台沒補成（手機更新頁可能不亮「有新版本」），原文見 auto-publish.log'

const KEY_PREFIX = 'desktop@'
const complete = (list) => PLATFORM_ORDER.every((p) => list.includes(p))

// 現在該看的版本；沒有要看的回 null。done 是自動發佈的 state.done，marks 是看到哪了
export function dueVersion(done, marks, now) {
  const [latest] = Object.entries(done)
    .filter(([key, d]) => key.startsWith(KEY_PREFIX) && d?.result === 'published')
    .map(([key, d]) => ({ version: key.slice(KEY_PREFIX.length), at: Date.parse(d.at) }))
    .sort((a, b) => compareVersions(b.version, a.version))
  if (!latest || !(now - latest.at <= WINDOW_MS)) return null
  const mark = marks[latest.version]
  return mark?.complete || (mark?.checkedAt && now - mark.checkedAt < GAP_MS) ? null : latest.version
}

// 看一版，回新的記號（不含 checkedAt）。查不到就丟錯
async function checkOne(version, prev, { gh, asnCli, readPlatforms, log }) {
  const { failed: _before, ...mark } = prev
  const ghText = (args) => {
    const r = gh(args)
    if (r.status !== 0) throw new Error(String(r.stderr).trim().slice(0, 300))
    return r.stdout
  }
  const planned = planPlatforms(gatherFacts(version, ghText)).platforms
  const current = await readPlatforms(version)
  if (current == null) return mark // 版本紀錄還沒寫，之後再看
  const next = mergePlatforms(current, planned)
  if (next.every((p) => current.includes(p))) return { ...mark, complete: complete(current) }
  const writes = mark.writes ?? 0
  if (writes >= MAX_WRITES) return { ...mark, failed: true }
  const r = await asnCli(['site', 'release', '--version', version, ...next.flatMap((p) => ['--platform', p])])
  if (r?.status !== 0) {
    log(`補 v${version} 的平台失敗，asn-cli 原文：${asnCliFail(r)}`)
    return { ...mark, writes: writes + 1, failed: true }
  }
  log(`已補 v${version} 的平台：${next.join('、')}`)
  return { ...mark, writes: writes + 1, complete: complete(next) }
}

// 回要存的新 marks（只留看的那一版）；這一輪沒有要看的回 null
export async function sweepPlatforms({ done, marks = {}, now, alerts, ...io }) {
  const version = dueVersion(done, marks, now)
  if (!version) return null
  let mark
  try {
    mark = await checkOne(version, marks[version] ?? {}, io)
  } catch (e) {
    io.log(`查 v${version} 的平台失敗：${e.message}`)
    mark = { ...marks[version], failed: true }
  }
  if (mark.failed) alerts.raise(FAILED_CAUSE, FAILED_CAUSE, FAILED_MESSAGE, `${KEY_PREFIX}${version}`)
  else alerts.resolve(FAILED_CAUSE)
  return { [version]: { ...mark, checkedAt: now } }
}

// auto_publish.mjs 在「沒事做」的那一輪呼叫。沒給 readPlatforms（測試的假環境）或只試跑模式就不做
export async function sweepAfterIdle({ opts, deps, done, marks, save, alerts }) {
  if (!deps.readPlatforms || opts.dryRunOnly) return
  try {
    const { gh, asnCli, readPlatforms, log } = deps
    const next = await sweepPlatforms({ done, marks, now: deps.now(), alerts, gh, asnCli, readPlatforms, log })
    if (next) save(next)
  } catch (e) {
    deps.log(`補平台這一步失敗（不影響發版）：${e.message}`)
  }
}
