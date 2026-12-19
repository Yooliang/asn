import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = p => fs.readFileSync(new URL(`../../ui/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const html = read('pages/list/list.html')
const START = '<asn-dialog v-if="partnerDlg.open" class="partner-dlg"'
const dlg = () => {
  const from = html.indexOf(START)
  assert.ok(from >= 0, '找不到開新夥伴對話框')
  const to = html.indexOf('</asn-dialog>', from)
  assert.ok(to > from, '對話框沒有收尾')
  return html.slice(from, to)
}

test('#1763 R10b 開新夥伴對話框：沒有舊按鈕、舊提示 class', () => {
  const d = dlg()
  assert.ok(d.length > 500, '切到的區塊太短，守門會是空的')
  assert.ok(!/aero-btn|partner-hint|partner-err/.test(d))
  const hand = d.match(/<button\b[^>]*>/g) || []
  assert.ok(hand.length > 0 && hand.every(b => /class="pdevice"/.test(b)), '除了選設備的卡片，不該再有手寫按鈕（選廠牌走 asn-choice-card）')
})

test('#1763 R10b 開新夥伴對話框：按鈕走共用 asn-button，排列走 asn-actions', () => {
  const d = dlg()
  assert.equal((d.match(/<asn-actions class="partner-actions"/g) || []).length, 2)
  for (const t of ['取消', '〈 上一步', '瀏覽…', 'LAUNCH_ACTION_TEXT[a]']) {
    assert.match(d, new RegExp(`<asn-button[^>]*>[^<]*${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^<]*</asn-button>`), `${t} 要是 asn-button`)
  }
  assert.match(d, /<asn-button level="primary" :state="partnerDlg\.step === 3 &amp;&amp; partnerDlg\.busy \? 'busy' : ''" :disabled="partnerDlg\.step < 3 \? !partnerCanNext : !partnerCanRun" @click="partnerDlg\.step < 3 \? partnerNext\(\) : submitPartnerDlg\(\)">\{\{ partnerDlg\.step < 3 \? '下一步 〉' : partnerDlg\.busy \? '送出中…' : '開始' \}\}<\/asn-button>/)
  const bar = d.slice(d.indexOf('<asn-actions class="partner-actions" v-else>'))
  const btns = bar.match(/<asn-button\b[^>]*>/g)
  assert.equal(btns.length, 3, '動作列只有取消、上一步、一顆主要鈕')
  assert.deepEqual(btns.map(b => b.includes('level="primary"')), [false, false, true], '取消與上一步在前，主要鈕只有一顆且在最後')
  assert.match(d, /<asn-button level="text" v-if="partnerDlg\.node === selfNode" @click\.prevent="browsePartnerCwd"/)
  assert.match(read('pages/list/list.js'), /app\.component\('asn-actions', AsnActions\)/)
  assert.match(read('pages/list/list.js'), /app\.component\('asn-button', AsnButton\)/)
})

test('#1763 R10c 窄版「開新夥伴」與電腦版是同一個對話框：窄版選單 → openPartnerDlg → partnerDlg，沒有另一份表單', () => {
  assert.match(read('parts/phone-frame.mjs'), /\$emit\('pick', 'launch'\)">開新夥伴<\/button>/)
  assert.match(read('lib/roster/narrow-phone-frame.mjs'), /\['create', 'join', 'launch'\]\.includes\(op\)/)
  const js = read('pages/list/list.js')
  assert.match(js, /else if \(pick === 'launch'\) openPartnerDlg\(\)/)
  assert.match(read('pages/list/buddy-menu.mjs'), /export function launchNewFromOp\(e\) \{ closeOpDlg\(\); openPartnerDlg\(e\?\.node \|\| ''\) \}/)
  assert.equal((html.match(/class="partner-dlg"/g) || []).length, 1, '開新夥伴的對話框只能有一份')
  assert.equal((html.match(/<asn-dialog[^>]*title="開新夥伴"/g) || []).length, 1)
  assert.match(read('pages/list/partner-dialog.mjs'), /export function openPartnerDlg\(nodeKey = ''\)/)
})
