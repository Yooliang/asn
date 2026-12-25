import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { IMG_C, backend, mountPane } from '../helpers/saved-loc-pane.mjs'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { renderMarkdown } from '../../ui/lib/chat/markdown.mjs'
import { emo, plain } from '../../ui/lib/chat/text.mjs'
import { startFakeRelay, withCodes } from '../fake-relay.mjs'
import { httpTransport, memStore } from '../helpers.mjs'
import { roomItems } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { withUnreadGroup } from '../../ui/lib/roster/unread-group.mjs'
import { speakableText } from '../../ui/lib/voice/tts-player.mjs'

const LIST = '(A) **先修** (B) 再說 (C) 都不要'
const shown = async (log, skin) => {
  const m = await mountPane(backend(), [IMG_C], { log, extra: () => ({ skin }) })
  try { return m.findAll('.msgs .m-body').map(e => e.textContent.trim()) } finally { m.unmount() }
}
const said = (k, text, o = {}) => ({ k, text, t: 1, id: text, ...o })

test('#7440 夥伴列的選項代號照原樣，臉照舊換；自己列選項也照原樣，單獨寫的照舊換', async () => {
  for (const skin of ['msn', 'line']) assert.deepEqual(await shown([
    said('them', LIST), said('them', '我建議 (A)'), said('them', '好了 :) (L)'),
    said('me', LIST), said('me', '選 (A)，不選 (1)'), said('me', '謝謝 (L) (Y) :D'),
    said('them', '(L) 大家好', { kind: 'human', who: '小明' }),
  ], skin), [
    '(A) 先修 (B) 再說 (C) 都不要', '我建議 (A)', '好了 🙂 (L)',
    '(A) 先修 (B) 再說 (C) 都不要', '選 (A)，不選 (1)', '謝謝 ❤️ 👍 😄',
    '❤️ 大家好',
  ])
})

test('#7440 同一段字先當自己的、再當夥伴的，各畫各的', async () => {
  assert.deepEqual(await shown([said('me', '(A)', { id: 'a' }), said('them', '(A)', { id: 'b' }), said('me', '(A)', { id: 'c' })]), ['😇', '(A)', '😇'])
})

test('#7440 接在英數字後面的括號、後面接英數字的冒號不是表情；中文緊接著的臉照舊', () => {
  for (const s of ['複雜度是 O(N)、count(*)、x(^)', '12:30:Deploy、PATH:$PATH、a:@b、C:Pictures、見:(1)']) assert.equal(plain(s), s)
  assert.deepEqual([plain('好 :Dthanks'), plain(':Pok'), plain('加 :$PATH', { ai: true })], ['好 😄thanks', '😛ok', '加 :$PATH'])
  assert.equal(plain('好:)OK :D ok:P 讚(Y) f(1)'), '好🙂OK 😄 ok😛 讚👍 f(1)')
  assert.equal(emo('<b>(L)&:)', {}), '&lt;b&gt;<span class="emo" title="(L)">❤️</span>&amp;<span class="emo" title=":)">🙂</span>')
})

test('#7440 長按選單裡的那一則、回覆時引用的那一行，跟訊息列一樣照原樣', async () => {
  const m = await mountPane(backend(), [IMG_C], { log: [said('them', '我建議 (A)', { seq: 7 })] })
  try {
    const body = m.find('.msgs .m-body')
    const fire = (type, init) => body.dispatchEvent(new m.window.MouseEvent(type, { bubbles: true, cancelable: true, ...init }))
    const down = new m.window.Event('pointerdown', { bubbles: true }); Object.assign(down, { pointerType: 'touch', button: 0, clientX: 5, clientY: 5 })
    body.dispatchEvent(down); fire('contextmenu', { clientX: 5, clientY: 5 })
    await m.nextTick()
    assert.equal(m.find('.msg-menu-layer .m-body').textContent.trim(), '我建議 (A)')
    await m.trigger(m.find('.msg-menu-item[data-key="reply"]'), 'click')
    await m.nextTick()
    assert.match(m.find('.reply-bar').textContent, /我建議 \(A\)/)
  } finally { m.unmount() }
})

test('#7440 名單上群組最後一句帶著是不是夥伴說的；念出來有代號、沒有臉', () => {
  const row = kind => roomItems([{ id: 'r1', name: '組', last_body: '(A)', last_from_name: '甲', last_from_kind: kind }])[0]
  assert.deepEqual([row('ai').lastAi, row('human').lastAi], [true, false])
  const html = readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
  assert.match(html, /emo\(x\.room\.last, \{ ai: x\.room\.lastAi \}\)/)
  const unread = withUnreadGroup([], [
    { kind: 'room', id: 'r1', unread: 1, room: { ...row('ai'), unread: 1 } }, { kind: 'room', id: 'r2', unread: 1, room: { ...row('human'), unread: 1 } },
    { kind: 'friend', id: 'f1', unread: 1, friend: { id: 'f1', unread: 1 } },
  ], '', () => '(A)')[0].items
  assert.deepEqual(unread.map(c => emo(c.psm, { ai: c.lastAi }).replace(/<[^>]+>/g, '')), ['甲：(A)', '甲：😇', '(A)'])
  assert.match(html, /emo\(c\.psm, \{ ai: c\.lastAi \}\)/)
  assert.equal(speakableText('建議 (A) :) 謝謝'), '建議 (A) 謝謝')
})

test('#7440 一則訊息只判斷一次是不是在列選項，段落多的長訊息不會重掃整則', () => {
  const real = String.prototype.matchAll
  const scans = opts => {
    let n = 0
    String.prototype.matchAll = function (re) { n += 1; return real.call(this, re) }
    try { renderMarkdown('- (L) 一 **二** (Y)\n'.repeat(1000), opts) } finally { String.prototype.matchAll = real }
    return n
  }
  assert.equal(scans({ ai: false }) - scans({ ai: true }), 1)
})

test('#7440 來信通知照原樣寫代號', async () => {
  const relay = await startFakeRelay({ node: 'T', members: [{ id: 'T', agents: [{ name: 'T-ASN', status: 'idle' }] }, { id: 'W', agents: [{ name: 'W-政策', status: 'idle' }] }].map(withCodes) })
  const core = new AsnCore({ transport: httpTransport(relay.url, 'T-ASN'), store: memStore(), selfNode: 'T', windowName: 'T-ASN', isChatVisible: async () => false, pollMs: 60_000, rosterMs: 60_000 })
  const lines = []
  core.on('notify', n => lines.push(n.line))
  try {
    relay.mail(1, { body: '我建議 (A) :)' })
    await core.start()
    assert.deepEqual(lines, ['我建議 (A) 🙂'])
  } finally { await core.stop(); await relay.close() }
})

test('#7440 訊息裡引用的那一行與它的提示照原樣', async () => {
  const m = await mountPane(backend(), [IMG_C], { log: [said('me', '好', { reply: { author: '甲', excerpt: '我建議 (A)' } })] })
  try {
    const quote = m.find('.msgs .quote')
    assert.equal(quote.querySelector('span').textContent, '我建議 (A)')
    assert.match(quote.title, /我建議 \(A\)$/)
  } finally { m.unmount() }
})

test('#7440 點名前的冒號、第幾條、幾月不是表情；單獨寫的照舊', () => {
  for (const s of ['寄給:@阿寶', '對象:@王小明、:@amy', '合約第(8)條', '第(6)項', '(6)月(8)日']) assert.equal(plain(s), s)
  assert.deepEqual([plain('氣死 :@'), plain('好聽(8)'), plain('(6) 哈哈')], ['氣死 😠', '好聽🎵', '😈 哈哈'])
})
