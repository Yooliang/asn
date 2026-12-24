import test, { afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { CATALOG } from '../../ui/lib/i18n/catalog.mjs'
import { setLang } from '../../ui/lib/i18n/lang.mjs'
import { noticeCodeOf, noticeBody } from '../../ui/lib/notice/notice-text.mjs'
import { NOTICE_ID, noticeChatBody, noticeFriend, noticeRows } from '../../ui/lib/notice/notice.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { P, backend, mountPane, settle } from '../helpers/saved-loc-pane.mjs'
import { memStore } from '../helpers.mjs'

afterEach(() => setLang('zh-Hant'))
const PARTNER = 'p_0123456789abcdef0123'
const down = { k: 'them', id: '1', t: 1, kind: 'notice:mux_down', text: '30家用：終端服務中斷，部分夥伴還沒接回\n斷了 3 位，已接回 1 位。還沒接回：甲、乙。請到「30家用」手動叫醒它們。',
  code: 'notice.mux_down.resumed_some', params: { device: '30家用', count: 3, resumed: 1, failed: '@notice.mux_down.part_failed', failed_list: '甲\n乙', renamed: '' } }
const ask = { k: 'them', id: '2', t: 2, kind: 'notice:waiting', node: 'wrk9b2', about: PARTNER, text: '30家用：夥伴「小文」停在要你選的畫面超過 5 分鐘\n要不要繼續？\n ❯ 1. 好\n   2. 不要',
  code: 'notice.waiting.stuck_attention', params: { device: '30家用', name: '小文', detail: '@notice.waiting.part_detail', detail_text: '要不要繼續？\n ❯ 1. 好\n   2. 不要' } }

test('#6493 繁中照原本的內文；英文依代碼查字，名字照原樣，清單用英文的分隔', () => {
  assert.equal(noticeBody(down), down.text)
  setLang('en')
  assert.equal(noticeBody(down), '30家用: The terminal service was interrupted, and some partners aren’t back yet\nDisconnected: 3. Brought back: 1. Not brought back: 甲, 乙. Go to “30家用” and wake them.')
  const renamed = noticeBody({ ...down, params: { ...down.params, renamed: '@notice.mux_down.part_renamed', renamed_count: 2, renamed_quoted: '丙\n丁' } })
  assert.match(renamed, /changed back to “丙”, “丁”\./)
})

test('#6493 通知頁那一列和通知內容：英文模式的標題、摘要、內文都是英文，終端畫面照原樣', () => {
  const rows = () => noticeRows([down, ask], { chatState: () => 'open' })
  assert.equal(rows()[1].title, '30家用：終端服務中斷，部分夥伴還沒接回')
  setLang('en')
  const [a, d] = rows()
  assert.equal(d.title, '30家用: The terminal service was interrupted, and some partners aren’t back yet')
  assert.match(d.summary, /^Disconnected: 3\./)
  assert.equal(d.text, noticeBody(down))
  assert.doesNotMatch(d.rest, /終端服務|手動叫醒/)
  assert.match(a.title, /^30家用: Partner “小文” has been waiting for more than 5 minutes for you to make a choice$/)
  assert.equal(a.screen, '要不要繼續？\n ❯ 1. 好\n   2. 不要')
  assert.equal(noticeChatBody(ask).screen, a.screen)
  assert.equal(noticeChatBody(ask).title, a.title)
})

test('#6493 沒有代碼、不認得的代碼、少了參數、壞掉的參數：英文模式也照原本的內文', () => {
  setLang('en')
  for (const [label, bad] of Object.entries({
    舊通知: { code: undefined, params: undefined }, 不認得: { code: 'notice.mux_down.nope' }, 少參數: { params: { device: '30家用' } }, 沒參數: { params: null },
    壞參數: { params: { ...down.params, count: { a: 1 } } }, 半句少參數: { params: { ...down.params, failed_list: undefined } },
  })) assert.equal(noticeBody({ ...down, ...bad }), down.text, label)
  assert.equal(noticeBody(null), '')
})

test('#6493 夥伴寫的字照原樣，寫成代碼的樣子也不會被換掉；其他地方查不到的照原字', () => {
  setLang('en')
  const typed = { ...ask, params: { ...ask.params, detail_text: '@notice.waiting.other' } }
  assert.match(noticeBody(typed), /\n@notice\.waiting\.other$/)
  assert.match(noticeBody({ ...down, params: { ...down.params, failed_list: '@notice.none\n乙' } }), /Not brought back: @notice\.none, 乙\./)
})

test('#6493 清單裡每一項帶自己的值，不會混到別項', () => {
  setLang('en')
  const list = ['@notice.inbox_watch.quota_out\twindow=@notice.inbox_watch.window_5h\treset=12/25 09:30', '@notice.inbox_watch.quota_out\twindow=@notice.inbox_watch.window_week\treset=12/27 08:00', '@notice.inbox_watch.quota_ok'].join('\n')
  const m = { kind: 'notice:inbox_watch', text: '原文', code: 'notice.inbox_watch.remind', params: { device: 'D', who: '@notice.inbox_watch.part_who', who_list: '甲', count: 2, minutes: 90, quota_list: list } }
  assert.match(noticeBody(m), /Quota: used up \(5-hour quota, resets 12\/25 09:30\), used up \(weekly quota, resets 12\/27 08:00\), OK$/)
})

test('#6493 收信時只留對得上種類的代碼與單純的參數', () => {
  const mail = { kind: 'notice:mux_down', notice_code: down.code, notice_params: down.params }
  assert.deepEqual(noticeCodeOf(mail), { code: down.code, params: down.params })
  assert.deepEqual(noticeCodeOf({ ...mail, notice_params: undefined }), { code: down.code, params: {} })
  for (const bad of [{ kind: 'notice:login' }, { kind: undefined }, { notice_code: 'chat.x.y' }, { notice_code: 'notice.mux_down.X' }, { notice_code: null }, { notice_params: [] }, { notice_params: { a: {} } }, { notice_params: { a: null } }, { notice_params: { a: 'x'.repeat(4001) } }]) assert.deepEqual(noticeCodeOf({ ...mail, ...bad }), {}, JSON.stringify(bad).slice(0, 60))
  assert.deepEqual(noticeCodeOf(null), {})
})

test('#6493 字串表裡每一句通知都有英文，英文裡沒有查不到的參數名', () => {
  const keys = Object.keys(CATALOG).filter(k => k.startsWith('notice.'))
  assert.ok(keys.length > 90, `只有 ${keys.length} 句`)
  const holes = s => [...new Set([...s.matchAll(/\{(\w+)\}/g)].map(m => m[1]))].sort()
  for (const k of keys) assert.deepEqual(holes(CATALOG[k].en), holes(CATALOG[k]['zh-Hant']), k)
})

test('#6493 從收信一路到對話畫面：代碼跟著存下來，英文模式顯示英文，換回繁中是原本的內文', async () => {
  const mail = { id: '00000000-0000-4000-8000-000000000001', from_node: 'A', from_agent: 'ASN 通知', to_agent: 'T-ASN', trust: 'member', created_at: '2026-12-08T00:00:01Z', kind: down.kind, body: down.text, notice_code: down.code, notice_params: down.params }
  const members = [{ id: 'T', agents: [{ name: 'T-ASN', status: 'idle' }] }, { id: 'A', agents: [] }]
  const core = new AsnCore({ transport: { list: async () => ({ members }), inbox: async () => ({ messages: [mail] }), ack: async () => ({}) }, store: memStore(), selfNode: 'T', windowName: 'T-ASN', isChatVisible: async () => false, pollMs: 60_000, rosterMs: 60_000 })
  let log
  try { await core.start(); log = [...core.logOf(NOTICE_ID)] } finally { await core.stop() }
  assert.deepEqual(log.map(m => [m.text, m.code, m.params]), [[down.text, down.code, down.params]])
  const m = await mountPane(backend(), [], { phone: true, log })
  try {
    P.friend = noticeFriend()
    await settle(m)
    assert.match(m.find('.m-body').textContent, /終端服務中斷/)
    setLang('en')
    await settle(m)
    assert.match(m.find('.m-body').textContent, /Not brought back: 甲, 乙\./)
    assert.doesNotMatch(m.find('.m-body').textContent, /終端服務/)
  } finally { setLang('zh-Hant'); m.unmount() }
})
