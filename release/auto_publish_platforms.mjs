import { gatherFacts, planPlatforms, mergePlatforms, PLATFORM_ORDER, realReadPlatforms } from './site_record_platforms.mjs'
import { compareVersions } from './auto_publish_core.mjs'
import { asnCliFail } from './asn_cli.mjs'

export { realReadPlatforms }
export const WINDOW_MS = 24 * 60 * 60 * 1000
export const GAP_MS = 15 * 60 * 1000
export const GRACE_MS = 30 * 60 * 1000
export const MAX_WRITES = 4
export const FAILED_CAUSE = 'platforms-failed'
export const FAILED_MESSAGE = '官網版本紀錄的平台沒補成（手機更新頁可能不亮「有新版本」），原文見 auto-publish.log'

const KEY_PREFIX = 'desktop@'
const PLAY = 'Play'
const complete = (list) => PLATFORM_ORDER.every((p) => list.includes(p))

const recentPublished = (done, now) => Object.entries(done)
  .filter(([key, d]) => key.startsWith(KEY_PREFIX) && d?.result === 'published')
  .map(([key, d]) => ({ version: key.slice(KEY_PREFIX.length), at: Date.parse(d.at) }))
  .filter(({ at }) => now - at <= WINDOW_MS)
  .sort((a, b) => compareVersions(b.version, a.version))

const settled = (mark, now) => mark?.complete || (mark?.checkedAt && now - mark.checkedAt < GAP_MS)

const dueEntry = (done, marks, now) => recentPublished(done, now).find(({ version }) => !settled(marks[version], now)) ?? null

export const dueVersion = (done, marks, now) => dueEntry(done, marks, now)?.version ?? null

const androidBroken = (a) => !!a.tagged && !!a.finished && a.conclusion !== 'success'

async function checkOne(version, prev, ageMs, { gh, asnCli, readPlatforms, log }) {
  const { failed: _before, androidFailed: wasBroken, ...mark } = prev
  const ghText = (args) => {
    const r = gh(args)
    if (r.status !== 0) throw new Error(String(r.stderr).trim().slice(0, 300))
    return r.stdout
  }
  const facts = gatherFacts(version, ghText)
  const planned = planPlatforms(facts).platforms
  const broken = androidBroken(facts.android)
  if (broken && !wasBroken) log(`v${version} 手機發版的 android-upload 沒成功（${facts.android.conclusion ?? '沒跑到'}），Play 不會標，要人工看那一次發版`)
  const androidOpen = broken || (!!wasBroken && facts.android.conclusion !== 'success')
  const current = await readPlatforms(version)
  const open = androidOpen && !(current ?? []).includes(PLAY)
  const done = (m) => (open ? { ...m, failed: true, androidFailed: true } : m)
  if (current == null) {
    if (ageMs <= GRACE_MS) return done(mark)
    log(`v${version} 發成已超過 ${GRACE_MS / 60000} 分鐘，官網還沒有這一版的版本紀錄`)
    return done({ ...mark, failed: true })
  }
  const next = mergePlatforms(current, planned)
  if (next.every((p) => current.includes(p))) return done({ ...mark, complete: complete(current) })
  const writes = mark.writes ?? 0
  if (writes >= MAX_WRITES) return done({ ...mark, failed: true })
  const r = await asnCli(['site', 'release', '--version', version, ...next.flatMap((p) => ['--platform', p])])
  if (r?.status !== 0) {
    log(`補 v${version} 的平台失敗，asn-cli 原文：${asnCliFail(r)}`)
    return done({ ...mark, writes: writes + 1, failed: true })
  }
  log(`已補 v${version} 的平台：${next.join('、')}`)
  return done({ ...mark, writes: writes + 1, complete: complete(next) })
}

export async function sweepPlatforms({ done, marks = {}, now, alerts, ...io }) {
  const entry = dueEntry(done, marks, now)
  if (!entry) return null
  const { version, at } = entry
  let mark
  try {
    mark = await checkOne(version, marks[version] ?? {}, now - at, io)
  } catch (e) {
    io.log(`查 v${version} 的平台失敗：${e.message}`)
    mark = { ...marks[version], failed: true }
  }
  const kept = Object.fromEntries(recentPublished(done, now).filter((r) => marks[r.version]).map((r) => [r.version, marks[r.version]]))
  const next = { ...kept, [version]: { ...mark, checkedAt: now } }
  const ref = `${KEY_PREFIX}${version}`
  if (mark.failed) alerts.raise(FAILED_CAUSE, FAILED_CAUSE, FAILED_MESSAGE, ref)
  else alerts.resolveIfDrained(FAILED_CAUSE, [ref], () => true)
  return next
}

export async function sweepRound({ deps, done, marks, save, alerts }) {
  if (!deps.readPlatforms) return
  try {
    const { gh, asnCli, readPlatforms, log } = deps
    const next = await sweepPlatforms({ done, marks, now: deps.now(), alerts, gh, asnCli, readPlatforms, log })
    if (next) save(next)
  } catch (e) {
    deps.log(`補平台這一步失敗（不影響發版）：${e.message}`)
  }
}
