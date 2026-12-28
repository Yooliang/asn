import test from 'node:test'
import assert from 'node:assert/strict'
import { shareUiLog, shareLogName, SHARE_LOG_RANGE } from '../../ui/lib/settings/share-log.mjs'
import { ABOUT_LOG_SHARE, SHARE_LOG_TEXT, aboutView } from '../../ui/lib/update/about-info.mjs'
import { AsnAboutPanel } from '../../ui/parts/about-panel.mjs'
import { PERF_HEAD } from '../../ui/lib/perf/perf-trace.mjs'
import { isAsnLog } from '../../ui/lib/core/ui-log.mjs'
import { mountComponent } from '../helpers/render.mjs'

const NOW = new Date('2026-12-28T04:00:00Z')

function shell(result = '{"ok":true}') {
  const shared = []
  return { shared, bridge: { shareFile: (name, mime, b64) => { shared.push({ name, mime, text: Buffer.from(b64, 'base64').toString('utf8') }); return typeof result === 'string' ? JSON.parse(result) : result } } }
}

test('#6291 傳送記錄：讀最近一天遮過的記錄，用系統分享送出一個文字檔，成功時不說話', async () => {
  const asked = []
  const s = shell()
  const msg = await shareUiLog({ api: { preview: async r => { asked.push(r); return { text: '2026-12-28T03:59:00Z info [ASN] 效能 卡頓 2400ms 頁面=對話頁\n' } } }, bridge: s.bridge, now: NOW, log: () => {} })
  assert.equal(msg, '')
  assert.deepEqual(asked, [SHARE_LOG_RANGE])
  assert.equal(SHARE_LOG_RANGE, '24h')
  assert.deepEqual(s.shared, [{ name: 'asn-log-2026-12-28.txt', mime: 'text/plain', text: '2026-12-28T03:59:00Z info [ASN] 效能 卡頓 2400ms 頁面=對話頁\n' }])
  assert.equal(shareLogName(NOW), 'asn-log-2026-12-28.txt')
})

test('#6291 傳送記錄：沒有記錄、讀不到、分享叫不出來、外殼不能分享，各說一句白話，原因只進記錄', async () => {
  const logs = []
  const log = (...a) => logs.push(a.join(' '))
  assert.equal(await shareUiLog({ api: { preview: async () => ({ text: '  \n' }) }, bridge: shell().bridge, now: NOW, log }), SHARE_LOG_TEXT.empty)
  assert.equal(await shareUiLog({ api: { preview: async () => { throw new Error('io') } }, bridge: shell().bridge, now: NOW, log }), SHARE_LOG_TEXT.failed)
  assert.equal(await shareUiLog({ api: { preview: async () => ({ text: 'x' }) }, bridge: shell({ error: 'failed' }).bridge, now: NOW, log }), SHARE_LOG_TEXT.failed)
  assert.equal(await shareUiLog({ api: { preview: async () => ({ text: 'x' }) }, bridge: null, now: NOW, log }), SHARE_LOG_TEXT.failed)
  assert.equal(logs.length, 3)
  assert.ok(logs.every(l => l.startsWith('[ASN] share log')))
})

test('#6291 手機的卡頓記錄本來就寫進畫面記錄（[ASN] 開頭），傳送記錄讀得到', () => {
  assert.ok(isAsnLog([`${PERF_HEAD} 卡頓`]))
})

test('#6291 關於頁：只有手機出現「傳送記錄」，按了交給殼；電腦、網頁不出現', async () => {
  assert.deepEqual(ABOUT_LOG_SHARE, { desktop: false, mobile: true, web: false })
  const about = aboutView({ deviceName: '手機' })
  const phone = mountComponent(AsnAboutPanel, { about, version: '0.4.23', layout: 'stack', showLogShare: true, logMsg: SHARE_LOG_TEXT.empty })
  try {
    const btn = phone.find('button.asn-about-share-log')
    assert.ok(btn.textContent.includes(SHARE_LOG_TEXT.button))
    assert.ok(phone.container.textContent.includes(SHARE_LOG_TEXT.note))
    assert.ok(phone.container.textContent.includes(SHARE_LOG_TEXT.empty))
    await phone.trigger(btn, 'click')
    assert.equal(phone.emitted('share-log')?.length, 1)
  } finally { phone.unmount() }
  for (const layout of ['split', 'stack']) {
    const m = mountComponent(AsnAboutPanel, { about, version: '0.4.23', layout })
    try { assert.equal(m.findAll('button.asn-about-share-log').length, 0, layout) } finally { m.unmount() }
  }
})
