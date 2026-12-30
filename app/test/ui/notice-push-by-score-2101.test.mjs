import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PUSH_THRESHOLD } from '../../ui/lib/notice/message-table.mjs'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r+\n/g, '\n')
const FN_DIR = 'supabase/functions'
const INDEX = `${FN_DIR}/relay/index.ts`

const edgeSources = () => fs.readdirSync(path.join(ROOT, FN_DIR), { recursive: true })
  .map(f => String(f).split(path.sep).join('/'))
  .filter(f => f.endsWith('.ts') && !f.endsWith('_test.ts'))
  .map(f => `${FN_DIR}/${f}`)

const action = name => `if (action === "${name}" && req.method === "POST") {`
const SITES = {
  asn_relay_waiting_notice: { rpcFile: INDEX, marker: action('waiting_notice') },
  asn_relay_misroute_notice: { rpcFile: INDEX, marker: action('misroute_notice') },
  asn_relay_mux_blind_notice: { rpcFile: INDEX, marker: action('mux_blind_notice') },
  asn_relay_app_crash_notice: { rpcFile: INDEX, marker: action('app_crash_notice') },
  asn_relay_mail_undone_notice: { rpcFile: INDEX, marker: action('mail_undone_notice') },
  asn_relay_line_push_quota: { rpcFile: `${FN_DIR}/_shared/line_push.ts`, marker: 'lineQuotaWake((t) => ring(t), (node) => {', markerFile: INDEX },
  asn_relay_mux_down_notice: { rpcFile: INDEX, marker: action('mux_down_notice') },
  asn_relay_mux_resume_notice: { rpcFile: `${FN_DIR}/_shared/mux_down_notice.ts`, marker: action('mux_resume_notice') },
  asn_relay_compact_notice: { rpcFile: INDEX, marker: action('compact_notice') },
  asn_relay_send_bridge_notice: { rpcFile: `${FN_DIR}/_shared/bridge_notice.ts`, marker: action('bridge_notice') },
  asn_relay_set_inbox_hold: { rpcFile: INDEX, marker: 'if ("inbox_hold_until" in b) {' },
  asn_relay_acct_report: { rpcFile: `${FN_DIR}/_shared/account_switch.ts`, marker: 'if (action && ACCT_ACTIONS.has(action)) {' },
  asn_relay_web_touch: { rpcFile: `${FN_DIR}/_shared/web_session.ts`, marker: 'export async function announceWebLogin(', markerFile: `${FN_DIR}/_shared/web_session.ts`, call: 'pushNoticeIfDue(' },
}
const WHEN = '什麼時候寄（一句白話）'
const CANNOT_PUSH = '推不了鎖屏'

function block(src, marker) {
  const start = src.indexOf(marker)
  if (start < 0) return null
  let depth = 0
  for (let i = src.indexOf('{\n', start + marker.length - 1); i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1)
  }
  return null
}

function tableRows(doc) {
  let head = null
  const rows = []
  for (const line of doc.split('\n')) {
    if (!line.startsWith('|')) { if (rows.length) break; continue }
    const cells = line.trim().slice(1, -1).split('|').map(c => c.trim())
    if (!head) { if (cells.includes('優先序')) head = cells; continue }
    if (/^[-: ]+$/.test(cells.join(''))) continue
    rows.push(Object.fromEntries(head.map((h, i) => [h, cells[i]])))
  }
  return rows
}

const sendersOf = r => [...r['誰寄出'].matchAll(/`([\w.]+)`/g)].map(m => ({ topic: r['種類代碼'].replace(/`/g, ''), fn: m[1] }))
const cannotPush = doc => tableRows(doc).filter(r => r[WHEN]?.includes(CANNOT_PUSH)).flatMap(sendersOf)
const sendersThatCanPush = doc => tableRows(doc)
  .filter(r => !r[WHEN]?.includes(CANNOT_PUSH))
  .filter(r => r['優先序'] !== '—' && (r['可調'] === '是' || Number(r['優先序']) >= PUSH_THRESHOLD))
  .flatMap(sendersOf)

const uncovered = senders => senders.filter(s => !SITES[s.fn]).map(s => `${s.topic}：${s.fn}`)

test('#2101 清單上會跳鎖屏或可調成跳鎖屏的種類：有登記寄後取用的地方，或表上寫明推不了', () => {
  const senders = sendersThatCanPush(read('docs/通知種類.md'))
  assert.ok(senders.length >= 14, `只讀到 ${senders.length} 組，守門可能是空的`)
  assert.deepEqual(uncovered(senders), [])
  assert.deepEqual(cannotPush(read('docs/通知種類.md')).map(s => s.topic), ['inbox_watch', 'new_device'])
})

test('#2101 每個登記的寄送點：寄出後有問要不要推', () => {
  for (const [fn, site] of Object.entries(SITES)) {
    const code = block(read(site.markerFile ?? INDEX), site.marker)
    assert.ok(code, `${fn}：找不到 ${site.marker}`)
    assert.ok(code.includes(site.call ?? 'pushNotice('), `${fn}：寄出後沒有問資料庫要不要推`)
  }
})

test('#2101 寄送函式只在登記的檔案呼叫，多一個呼叫點要先登記', () => {
  const files = edgeSources()
  assert.ok(files.length > 30, `只掃到 ${files.length} 個檔`)
  for (const fn of [...Object.keys(SITES), ...cannotPush(read('docs/通知種類.md')).map(s => s.fn)]) {
    const callers = files.filter(f => read(f).includes(`"${fn}"`))
    assert.deepEqual(callers, SITES[fn] ? [SITES[fn].rpcFile] : [], fn)
  }
})

test('#2101 後台函式不自己依種類推系統通知：夥伴在等你那一種只從取用結果出', () => {
  const direct = edgeSources()
    .filter(f => !f.endsWith('_shared/notice_push.ts'))
    .filter(f => /notifyPush\([^\n]*"waiting"/.test(read(f)))
  assert.deepEqual(direct, [])
  assert.match(read(`${FN_DIR}/_shared/notice_push.ts`), /data\?\.push !== true\) return;[\s\S]*notifyPush\(/)
})

test('#2101 守門自己抓得到：新種類沒登記寄送點、區塊裡拿掉取用都會紅', () => {
  const doc = read('docs/通知種類.md')
  const extra = `${doc.split('\n').find(l => l.startsWith('| `misroute`')).replace('asn_relay_misroute_notice', 'asn_relay_new_thing_notice').replace('`misroute`', '`new_thing`')}`
  const widened = doc.replace('| `mux_down`', `${extra}\n| \`mux_down\``)
  assert.deepEqual(uncovered(sendersThatCanPush(widened)), ['new_thing：asn_relay_new_thing_notice'])
  assert.deepEqual(uncovered(sendersThatCanPush(doc.replace(`；${CANNOT_PUSH}）`, '）'))), ['inbox_watch：asn_relay_inbox_watch'])
  const src = read(INDEX)
  const code = block(src, SITES.asn_relay_misroute_notice.marker)
  assert.equal(block(src.replace(code, code.replace('pushNotice(', 'noop(')), SITES.asn_relay_misroute_notice.marker).includes('pushNotice('), false)
})
