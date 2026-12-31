import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { inMainTree } from './release_pr_launch.mjs'
import { SIDES } from './deploy_record.mjs'

export const BACKEND_EVERY_MS = 5 * 60 * 1000
export const BACKEND_TIMEOUT_MS = 20 * 60 * 1000
export const BACKEND_FAILED_MESSAGE = '後台自動部署沒做成，需要的後台沒上之前不會發版；不會自動重套資料庫，原因看 auto-publish.log'
export const deployedMessage = (sha, labels) => `後台已自動部署（主線 ${sha}：${labels}）`
export const blockedMessage = reason => `後台有改動沒有自動部署，要人處理：${reason}`
const SIDE_ORDER = [SIDES.db, SIDES.fn]
export const labelsOfSides = key => key.split('+').map(k => SIDE_ORDER.find(s => s.key === k).label).join('、')
export function sidesOf(labels) {
  const parts = String(labels).split('、')
  const picked = SIDE_ORDER.filter(s => parts.includes(s.label))
  if (picked.length === 0 || picked.map(s => s.label).join('、') !== String(labels)) return null
  return picked.map(s => s.key).join('+')
}
export const gateOpenMessage = labels => `後台部署沒通過檢查，${labels}的部署紀錄又撤銷失敗：自動發版可能照常放行，請馬上停發版`

const DEPLOYED = /^ASN_BACKEND_DEPLOYED ([0-9a-f]{8}) (.+?)\r?$/m
const BLOCKED = /^ASN_BACKEND_BLOCKED (.+?)\r?$/m
const GATE_OPEN = /^ASN_BACKEND_GATE_OPEN (.+?)\r?$/m
const SECRET = /(sbp_|eyJ)[A-Za-z0-9_.-]+/g

export function runBackendFromMain(deps, { dryRun = false, tmpRoot = os.tmpdir() } = {}) {
  return inMainTree(deps, { tmpRoot, prefix: 'asn-backend-script-' }, ({ tree }) => {
    const script = path.join(tree, 'release', 'backend_auto.mjs')
    if (!fs.existsSync(script)) return { status: 0, stdout: '', stderr: '' }
    return deps.spawn(process.execPath, [script, ...(dryRun ? ['--dry-run'] : [])], { cwd: tree, timeout: BACKEND_TIMEOUT_MS })
  })
}

const rounds = new WeakMap()

const lostNotice = what => ({ noAlert: true, failNote: `後台自動部署的${what}通知沒貼到群組，內容看 auto-publish.log` })

function report(state, r, post, keep) {
  const open = GATE_OPEN.exec(r.stdout ?? '')?.[1]
  if (open) state.urgent = gateOpenMessage(open)
  if (state.urgent && post(state.urgent)) state.urgent = ''
  if (open) return
  if (r.status !== 0) {
    if (state.told !== 'failed' && post(BACKEND_FAILED_MESSAGE, lostNotice('「沒做成」'))) state.told = 'failed'
    return
  }
  const deployed = DEPLOYED.exec(r.stdout ?? '')
  if (deployed && !post(deployedMessage(deployed[1], deployed[2]), { noAlert: true })) keep(deployed[1], deployed[2])
  const blocked = BLOCKED.exec(r.stdout ?? '')?.[1] ?? ''
  const repeated = blocked !== '' && blocked === state.seen
  state.seen = blocked
  if (!blocked) state.told = ''
  else if (repeated && state.told !== blocked && post(blockedMessage(blocked), lostNotice('「要人處理」'))) state.told = blocked
}

export function backendRound(opts, deps, post, { run = runBackendFromMain, keep = () => {} } = {}) {
  const state = rounds.get(deps) ?? { at: -Infinity, told: '', seen: '' }
  rounds.set(deps, state)
  const now = deps.now()
  if (now - state.at < BACKEND_EVERY_MS) return
  state.at = now
  let r
  try {
    r = run(deps, { dryRun: false })
  } catch (e) {
    r = { status: 1, stdout: '', stderr: e.message }
  }
  const output = `${r.stdout ?? ''}\n--- stderr ---\n${r.stderr ?? ''}`.replace(SECRET, '<遮>')
  deps.log(`後台部署檢查結束碼 ${r.status}\n--- stdout ---\n${output}`)
  report(state, r, post, keep)
}
