// #2702 審查必修（手機封存失敗只出一次提示、白話句、無殘留的「重新整理名單」）。行為測試真的跑 createOpRunner＋makeOpRun。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { createOpRunner, makeOpRun } from '../../ui/lib/partner/partner-ops-ui.mjs'
import { UNKNOWN_PARTNER_PLAIN, UNKNOWN_PARTNER_HEAD, isUnknownPartner, opErrorText } from '../../ui/lib/partner/partner-ops.mjs'
import { showResult, currentResult, dismissResult } from '../../ui/lib/core/ui-kit.mjs'
import { PID, fid } from '../fake-relay.mjs'

const rootUrl = new URL('../../', import.meta.url)
const read = f => readFileSync(new URL(f, rootUrl), 'utf8').replace(/\r\n/g, '\n')
const F = (node, agent, extra = {}) => ({ id: fid(node, agent), node, partnerId: PID(node, agent), agent, nick: agent, status: 'online', engine: 'claude', device: '設備', ...extra })
const quiet = async fn => { const i = console.info, w = console.warn; console.info = () => {}; console.warn = () => {}; try { await fn() } finally { console.info = i; console.warn = w; dismissResult() } }

// 取出手機真正的 onArchived 原始碼並執行（不抄第二份）
const mobileOnArchived = core => {
  const src = read('ui/pages/m/use-ops-requests.mjs')
  const a = src.indexOf('const onArchived = async r => {')
  const body = src.slice(a, src.indexOf('const opRunner = createOpRunner'))
  return new Function('core', 'showResult', `${body}\nreturn onArchived`)(core, showResult)
}

test('_2702_手機封存失敗_提示只出一次_夥伴名開頭_不含登記', async () => {
  await quiet(async () => {
    let refreshed = 0
    const onArchived = mobileOnArchived({ refreshRoster: async () => { refreshed++ } })
    const state = { runs: {} }
    const runner = createOpRunner({ api: { partnerArchive: async () => { throw new Error('boom') } }, state, run: makeOpRun({ onArchived }), setTimer: () => 0, clearTimer: () => {} })
    const seq0 = currentResult().seq
    await runner.start(F('H', '小文'), 'archive', {})
    assert.equal(currentResult().seq, seq0 + 1, '失敗只出一次結果提示')
    assert.equal(currentResult().kind, 'fail'); assert.ok(currentResult().text.startsWith('小文：'))
    assert.equal(refreshed, 0)
    dismissResult()
    // 還沒有夥伴代號：文字不含「登記」
    const seq1 = currentResult().seq
    await runner.start({ ...F('H', '小文'), partnerId: undefined }, 'archive', {})
    assert.equal(currentResult().seq, seq1 + 1)
    assert.doesNotMatch(currentResult().text, /登記/)
  })
})

test('_2702_手機封存成功_提示一次並重新拉名單', async () => {
  await quiet(async () => {
    let refreshed = 0
    const onArchived = mobileOnArchived({ refreshRoster: async () => { refreshed++ } })
    const runner = createOpRunner({ api: { partnerArchive: async () => ({ ok: true }) }, state: { runs: {} }, run: makeOpRun({ onArchived }), setTimer: () => 0, clearTimer: () => {} })
    const seq0 = currentResult().seq
    await runner.start(F('H', '小文'), 'archive', {})
    assert.equal(currentResult().seq, seq0 + 1); assert.equal(currentResult().kind, 'ok'); assert.equal(refreshed, 1)
  })
})

test('_2702_白話句_找不到夥伴那句不提名單', () => {
  assert.equal(UNKNOWN_PARTNER_PLAIN, 'ASN 找不到這位夥伴，可能已經關閉了。如果它還在，稍後再操作一次。')
})

test('_2702_app/ui 不再叫人重新整理名單', () => {
  const hits = []
  const walk = dir => { for (const n of readdirSync(dir)) { const p = `${dir}/${n}`; if (statSync(p).isDirectory()) walk(p); else if (/\.(mjs|js|html)$/.test(n) && /重新整理名單/.test(readFileSync(p, 'utf8'))) hits.push(p) } }
  walk(new URL('ui', rootUrl).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
  assert.deepEqual(hits, [])
})

// F3b 改 Rust 之前這條會紅（預期）：Rust 回給畫面的字串常數也不能叫人重新整理名單（畫面只有電腦與手機，沒有那個動作）
test('_2702_Rust 原始碼的字串常數也不叫人重新整理名單', () => {
  const hits = []
  const walk = dir => {
    for (const n of readdirSync(dir)) {
      const p = `${dir}/${n}`
      if (statSync(p).isDirectory()) { if (n !== 'tests') walk(p); continue }
      if (!n.endsWith('.rs') || /tests?\.rs$/.test(n)) continue
      const code = readFileSync(p, 'utf8').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n')
      const cut = code.indexOf('#[cfg(test)]')   // 測試模組在檔尾：之後的不算
      if (/重新整理名單/.test(cut >= 0 ? code.slice(0, cut) : code)) hits.push(p)
    }
  }
  walk(new URL('src-tauri/src', rootUrl).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
  assert.deepEqual(hits, [])
})

// 前端不另外攔：Rust 端任何白話句都不含英文代號或內部字樣就能原樣放行（reasonText／opErrorText 只過濾沒有中文的字串）
test('_2702_前端認得的句首與 Rust 端 UNKNOWN_PARTNER 同字', () => {
  const m = /const UNKNOWN_PARTNER: &str = "([^"]+)";/.exec(read('src-tauri/src/bridge/partner_ops/addressed.rs'))
  assert.ok(m && isUnknownPartner(m[1]) && m[1].startsWith(UNKNOWN_PARTNER_HEAD), m?.[1])
  assert.equal(opErrorText(m[1]), UNKNOWN_PARTNER_PLAIN)
})

test('_2702_Rust 端自己擋下的句子走到畫面不含英文代號與內部字樣', () => {
  const src = read('src-tauri/src/bridge/partner_ops.rs') + read('src-tauri/src/bridge/partner_ops/addressed.rs')
  const lits = [...src.matchAll(/const (?:NO_PARTNER_ID|NO_PARTNER_WINDOW|UNKNOWN_PARTNER): &str = "([^"]+)"/g)].map(m => m[1])
  assert.equal(lits.length, 3)
  for (const s of lits) assert.doesNotMatch(s, /[A-Za-z_]{3,}|partner|重新整理名單|登記/, s)
})

// ---------- 複審：這台電腦／記錄收縮／對照／白話／aria ----------
import { buildLocalNotices, pruneDismissed, AsnNoticeList } from '../../ui/lib/notice/notice-local.mjs'
import { FILL_NOT_LISTED_HEAD } from '../../ui/lib/partner/keyless-watch.mjs'
import { archiveResultText } from '../../ui/lib/partner/archive.mjs'
import { acctErrorText } from '../../ui/lib/account/acct-error.mjs'
import { switchFailReason } from '../../ui/lib/account/switch-result.mjs'
import { mountComponent } from '../helpers/render.mjs'

test('_2702_通知寫明是這台電腦_標題與兩行內文', () => {
  const [row] = buildLocalNotices({ keyless: { removable: ['甲'], config: ['乙'] } })
  assert.equal(row.title, '這台電腦上有 2 位內建通道夥伴現在不會出現在名單上')
  assert.ok(row.lines[0].startsWith('這台電腦上，')); assert.ok(row.lines[1].startsWith('這台電腦上還有'))
})

test('_2702_關掉的記錄收成與現有成員的交集_修好又壞的同一位會再提醒', () => {
  const batch = ['甲', '乙'].sort().join('\u0002')
  const dismissed = { keyless: batch, unnumbered: '' }
  // 乙補好了：現有只剩甲；記錄要收成甲
  const shrunk = pruneDismissed(dismissed, { keyless: { removable: ['甲'], config: [] } })
  assert.equal(shrunk.keyless, '甲')
  // 乙又壞了：不在記錄裡，要再提醒
  const again = buildLocalNotices({ keyless: { removable: ['甲'], config: ['乙'] }, dismissed: shrunk })
  assert.equal(again.length, 1)
  // 沒收縮時乙會被當舊成員而不提醒（對照，證明上面是收縮的功勞）
  assert.equal(buildLocalNotices({ keyless: { removable: ['甲'], config: ['乙'] }, dismissed }).length, 0)
  // 沒編號那一種同樣收縮
  const un = [{ node: 'N', name: 'a' }, { node: 'N', name: 'b' }]
  const key = un.map(x => `${x.node}\u0001${x.name}`).sort().join('\u0002')
  assert.equal(pruneDismissed({ keyless: '', unnumbered: key }, { unnumberedList: [un[0]] }).unnumbered, 'N\u0001a')
})

test('_2702_JS 的補好沒放回句首與 Rust 常數同字', () => {
  const rs = read('src-tauri/src/bridge/engines/acp.rs')
  const m = /const FILL_NOT_LISTED: &str = "([^"]+)";/.exec(rs)
  assert.ok(m, '找得到 Rust 常數')
  assert.ok(m[1].startsWith(FILL_NOT_LISTED_HEAD), `Rust：${m[1]}`)
})

test('_2702_封存失敗電腦與手機同一種句子_夥伴名加原因_不接再按一次', async () => {
  await quiet(async () => {
    const f = F('H', '小文')
    const r = { ok: false, text: '封存失敗，請稍後再試' }
    const desktop = archiveResultText(f, r)
    const state = { runs: {} }
    const runner = createOpRunner({ api: {}, state, run: makeOpRun({ archive: async () => r }), setTimer: () => 0, clearTimer: () => {} })
    await runner.start(f, 'archive', {})
    assert.equal(currentResult().text, desktop)
    assert.equal(desktop, '小文：封存失敗，請稍後再試')
    assert.doesNotMatch(desktop, /再按一次/)
    assert.equal(archiveResultText(f, { ok: true, text: '已封存' }), '已封存')
  })
})

test('_2702_資料格式不對改成使用者能做的事_也不出現 agy', () => {
  for (const t of [acctErrorText(new Error('acct_switch HTTP 400 bad_request')), switchFailReason({ error: 'HTTP 400 bad_request' })]) {
    assert.match(t, /更新/); assert.doesNotMatch(t, /稍後再操作一次/)
  }
  assert.doesNotMatch(read('ui/lib/partner/partner-ops-ui.mjs').replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/engine === .agy.|'agy'/g, ''), /agy/)
})

test('_2702_兩則通知的關掉按鈕帶標題的 aria-label', () => {
  const rows = buildLocalNotices({ keyless: { removable: ['甲'], config: [] }, unnumberedList: [{ node: 'N', name: 'a' }] })
  assert.equal(rows.length, 2)
  const m = mountComponent(AsnNoticeList, V => V.reactive({ rows, confirm: null }))
  try {
    const labels = [...m.findAll('.ln-acts button')].map(b => b.getAttribute('aria-label')).filter(Boolean)
    assert.deepEqual(labels, rows.map(r => `關掉：${r.title}`))
  } finally { m.unmount?.() }
})
