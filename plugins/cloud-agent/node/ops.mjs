import { api, cfg, saveName } from './lib.mjs'
import { moveReport, reportOf, rosterFields } from './report-data.mjs'
import { agentsOf, moveDoing } from './doing.mjs'

const INFO_MAX = 3800
const RESEND_MS = [500, 1500, 4000]
const no = detail => ({ status: 'failed', detail })

function info(name, presence) {
  const { model, cwd, started_at, context_used, context_limit } = reportOf(name)
  const agents = agentsOf(name).slice(0, 20)
  const out = () => ({
    kind: 'cloud', engine: cfg.engine, status: rosterFields(name, presence).status,
    ...(model ? { model } : {}), ...(cwd ? { cwd } : {}), ...(started_at ? { started_at } : {}),
    ...(context_used == null ? {} : { context: { used: context_used, ...(context_limit ? { limit: context_limit } : {}) } }),
    ...(agents.length ? { subagents: agents } : {}),
  })
  while (agents.length && Buffer.byteLength(JSON.stringify(out())) > INFO_MAX) agents.pop()
  return out()
}

async function rename(people, i, name, renamed) {
  if (!name) return no('沒有收到新名字，請再試一次')
  const windows = people.map(({ name: now, partner_id, engine }, k) => ({ name: k === i ? name : now, partner_id, engine }))
  let res
  try { res = await api('partner_sync', { method: 'POST', body: { windows } }) }
  catch (e) {
    if (e.status === 400) return no('ASN 沒有收下這個名字，名字沒有改，請換一個')
    if (e.status < 500) return no('ASN 現在不收改名，名字沒有改，請稍後再試')
    await renamed(null)
    return { status: 'unconfirmed', detail: 'ASN 沒有回應，還不確定有沒有改成' }
  }
  if (res.dropped?.length || res.refused?.includes(people[i].partner_id)) return no('ASN 沒有收下這個名字，名字沒有改，請換一個')
  const was = cfg.names[i]
  try { saveName(i, name) } catch (e) { await renamed(null); throw e }
  moveReport(was, name)
  moveDoing(was, name)
  await renamed({ i, was })
  return { status: 'ok', result: { new_name: name } }
}

async function run(op, { people, presence, renamed }) {
  const i = people.findIndex(p => p.partner_id && p.partner_id === op.partner_id)
  if (i < 0) return no('這個雲端節點上沒有這位夥伴，請重新整理名單')
  if (op.op === 'info') return { status: 'ok', result: info(cfg.names[i], presence()) }
  if (op.op === 'rename') return await rename(people, i, op.new_name, renamed)
  return no('這是雲端夥伴，沒有視窗，不能從這裡操作')
}

async function tell(id, answer, log) {
  for (const wait of [...RESEND_MS, null]) {
    try { await api('partner_op_result', { method: 'POST', body: { id, ...answer } }); return }
    catch (e) {
      if (e.status < 500 || wait === null) { log(`partner_op_result failed ${id}: ${e.message}`); return }
      await new Promise(r => setTimeout(r, wait))
    }
  }
}

export async function takeOps({ partners, presence, renamed, log }) {
  let ops
  try { ({ ops } = await api('partner_op_pending')) } catch (e) { if (e.status !== 403 && e.status !== 404) log(`partner_op_pending failed: ${e.message}`); return }
  for (const op of ops ?? []) {
    let answer
    try { answer = await run(op, { people: await partners(), presence, renamed }) }
    catch (e) { log(`partner_op ${op.op} failed: ${e.message}`); answer = no('雲端夥伴那邊沒有做成，請稍後再試') }
    log(`partner_op ${op.op} ${answer.status}`)
    await tell(op.id, answer, log)
  }
}
