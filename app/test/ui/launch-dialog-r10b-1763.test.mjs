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
  assert.ok(hand.length > 0 && hand.every(b => /class="(pdevice|pmodel)"/.test(b)), '除了選設備、選廠牌的卡片，不該再有手寫按鈕')
})

test('#1763 R10b 開新夥伴對話框：按鈕走共用 asn-button，排列走 asn-actions', () => {
  const d = dlg()
  assert.equal((d.match(/<asn-actions class="partner-actions"/g) || []).length, 2)
  for (const t of ['取消', '〈 上一步', '下一步 〉', '開始', '瀏覽…', 'LAUNCH_ACTION_TEXT[a]']) {
    assert.match(d, new RegExp(`<asn-button[^>]*>[^<]*${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^<]*</asn-button>`), `${t} 要是 asn-button`)
  }
  assert.match(d, /<asn-button level="primary" v-else :state="partnerDlg\.busy \? 'busy' : ''" :disabled="!partnerCanRun" @click="submitPartnerDlg">/)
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
