import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnReleaseLog, AsnUpdatePanel, PLAY_ITEMS, updateItems } from '../../ui/parts/update-panel.mjs'
import { GuideDoc } from '../../ui/lib/settings/guide-doc.mjs'
import { LOADING_TEXT, UNREADABLE_TEXT } from '../../ui/lib/update/releases.mjs'
import { PLAY_LATEST_TEXT, PLAY_NOTICE_NOT_AUTO } from '../../ui/lib/update/play-update.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { mountComponent } from '../helpers/render.mjs'

const read = f => fs.readFileSync(new URL('../../' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const panel = (status, extra = {}) => mountComponent(AsnUpdatePanel, { items: updateItems(capsDesktop), layout: 'split', autoCheck: true, status, ...extra })

test('#2425 檢查結果：成功走 ok、失敗走 fail、進行中走 busy，有新版與按鈕提示走 AsnNote；細節行在下面', () => {
  const cases = [['ok', 'p.asn-status.k-ok'], ['err', 'p.asn-status.k-fail'], ['busy', 'p.asn-status.k-busy'], ['new', 'p.asn-note'], ['idle', 'p.asn-note']]
  for (const [tone, sel] of cases) {
    const m = panel({ tone, head: '標題' + tone, lines: ['細節一', '細節二'] })
    try {
      assert.equal(m.find('.upd-result ' + sel).textContent.trim(), '標題' + tone, tone)
      assert.deepEqual(m.findAll('.upd-result small').map(x => x.textContent), ['細節一', '細節二'])
      assert.equal(m.findAll('.upd-status, .tone-ok, .tone-new, .tone-err').length, 0)
    } finally { m.unmount() }
  }
})

test('#2425 版本記錄的提示：讀取中是 busy、讀不到是 unreadable（有重試）、沒資料是 empty，電腦與手機同一個元件', async () => {
  for (const layout of ['split', 'stack']) {
    const loading = mountComponent(AsnReleaseLog, { log: [], note: LOADING_TEXT, retry: false, layout })
    try { assert.equal(loading.findAll('p.asn-status.k-busy').length, 1); assert.equal(loading.findAll('.chlog-none, .m-note').length, 0) } finally { loading.unmount() }
    const bad = mountComponent(AsnReleaseLog, { log: [], note: UNREADABLE_TEXT, retry: true, layout })
    try {
      assert.equal(bad.findAll('p.asn-status.k-unreadable').length, 1)
      assert.equal(bad.findAll('button').length, 1)
      await bad.trigger(bad.find('button'), 'click')
      assert.equal(bad.emitted('retry').length, 1)
    } finally { bad.unmount() }
    const none = mountComponent(AsnReleaseLog, { log: [], note: '還沒有版本紀錄。', retry: false, layout })
    try { assert.equal(none.findAll('p.asn-status.k-empty').length, 1); assert.equal(none.findAll('button').length, 0) } finally { none.unmount() }
  }
})

test('#2425 手機的 Play 更新提示：最新走 ok、其餘說明走 AsnNote', () => {
  const m = mountComponent(AsnUpdatePanel, { items: PLAY_ITEMS, layout: 'stack', play: { kind: 'latest' } })
  try { assert.equal(m.find('p.asn-status.k-ok').textContent, PLAY_LATEST_TEXT) } finally { m.unmount() }
  const n = mountComponent(AsnUpdatePanel, { items: PLAY_ITEMS, layout: 'stack', play: { kind: 'unknown' } })
  try { assert.equal(n.find('p.asn-note').textContent, PLAY_NOTICE_NOT_AUTO) } finally { n.unmount() }
})

test('#2425 指引文件的提醒區塊走 AsnNote，舊的 g-note 規則已清掉', () => {
  const m = mountComponent(GuideDoc, { guide: { title: '標題', blocks: [{ k: 'p', t: '內文' }, { k: 'note', t: '提醒一句' }] } })
  try {
    assert.equal(m.find('p.asn-note').textContent, '提醒一句')
    assert.equal(m.findAll('.g-note').length, 0)
  } finally { m.unmount() }
  assert.ok(!/\.g-note/.test(read('ui/parts/style-shell.css')))
})
