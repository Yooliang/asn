import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { mountComponent } from '../helpers/render.mjs'
import { memStore } from '../helpers.mjs'

const warm = mountComponent({ render: () => null })
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { choicePlain, splitChoice } = await import('../../ui/lib/partner/ask-choice.mjs')
const { askDoneText, askLabel } = await import('../../ui/lib/partner/ask-reply.mjs')
const { excerptOf, quoteShown, withoutQuote } = await import('../../ui/lib/chat/reply-quote.mjs')
const { callReply } = await import('../../ui/lib/call/call-reply.mjs')
const { AsnCore } = await import('../../ui/lib/core/core.mjs')
const { lastWordsAt } = await import('../../ui/lib/mobile/mobile.mjs')
const { roomItems } = await import('../../ui/lib/mobile/mobile-rooms.mjs')
const { t } = await import('../../ui/lib/i18n/t.mjs')
warm.unmount()

const ask = (question, ...labels) => `[ASN_ASK]\n${question}\n${labels.map((l, i) => `${i + 1}. ${l}`).join('\n')}\n[ASN_ASK_END]`
const BLOCK = ask('要先修哪一個？', '登入畫面', '通知聲音')
const LETTER = `兩個問題都找到了。\n\n${BLOCK}`
const FULL = '兩個問題都找到了。\n\n要先修哪一個？\n\n1. 登入畫面\n2. 通知聲音'
const NEXT = ask('要現在發版嗎？', '現在', '晚上')
const PERM = '［授權詢問 AB12］Gemini 想做這件事，要不要放行？\n寫入：/w/a.txt\n起因：夥伴甲 的來信\n請回信給我：「允許 AB12」、「拒絕 AB12」、「全部允許 AB12」，5 分鐘內沒回會自動拒絕'
const say = (n, choice) => t('chat.pick_say', { n, choice })
const PAL = { id: 'M1/p1', node: 'M1', agent: 'a1', nick: '小明', engine: 'gemini', status: 'idle', partnerId: `p_${'1'.repeat(20)}` }

const open = (log, extra = {}) => {
  let live = null
  const m = mountComponent(ChatPane, V => (live = V.reactive({ friend: PAL, me: { nick: '阿華', status: 'online' }, log, noBar: true, active: true, ...extra })), { globals: { requestAnimationFrame: f => setTimeout(f) } })
  const settle = async () => { for (let i = 0; i < 8; i++) { await new Promise(r => setTimeout(r)); await m.nextTick() } }
  const labels = () => m.findAll('.ask-act button').map(b => b.textContent.trim())
  const press = async label => { await m.trigger(m.findAll('.ask-act button').find(b => b.textContent.trim() === label), 'click'); await settle() }
  return { m, live, sent: () => m.emitted('send').map(a => a[0]), log: live.log, settle, labels, press, done: () => m.findAll('.ask-done').map(e => e.textContent), text: () => m.container.textContent }
}
const them = (text, id = 'a', t = 1) => ({ k: 'them', text, t, id })
const me = (text, id = 'b', t = 2) => ({ k: 'me', text, t, id })

test('#9068 認得題目和二到四個選項，標記不留在文字裡', () => {
  assert.deepEqual(splitChoice(LETTER), { asked: '兩個問題都找到了。\n\n要先修哪一個？', labels: ['登入畫面', '通知聲音'], full: FULL })
  assert.deepEqual(splitChoice(`${ask('選哪個？\n都可以改回來', '甲', '乙', '丙', '丁').replaceAll('\n', '\r\n')}\r\n`)?.labels, ['甲', '乙', '丙', '丁'])
  for (const same of [BLOCK.replaceAll('[', ' \t['), BLOCK.replaceAll(']', '] '), BLOCK.replaceAll('\n', '\n  '), BLOCK.replaceAll('. ', '．'), BLOCK.replaceAll('. ', '：')]) assert.deepEqual(splitChoice(same)?.labels, ['登入畫面', '通知聲音'], same)
  assert.equal(splitChoice(ask('\u200b\n選哪個？\n都可以', '甲', '乙')).asked, '\u200b\n選哪個？\n都可以')
  assert.deepEqual(splitChoice(BLOCK.replace('1. ', '1、').replace('2. ', '2）'))?.labels, ['登入畫面', '通知聲音'])
})

test('#9068 寫壞的整段照文字顯示，一個字都不少', () => {
  const broken = {
    只有一個選項: ask('要修嗎？', '修'),
    五個選項: ask('哪個？', '甲', '乙', '丙', '丁', '戊'),
    沒有題目: '[ASN_ASK]\n1. 甲\n2. 乙\n[ASN_ASK_END]',
    編號跳號: BLOCK.replace('2. ', '3. '),
    選項中間夾一行: BLOCK.replace('\n2. ', '\n說明\n2. '),
    沒有收尾: BLOCK.replace('\n[ASN_ASK_END]', ''),
    收尾之後還有字: `${BLOCK}\n謝謝`,
    兩題: `${BLOCK}\n${NEXT}`,
    選項太長: ask('哪個？', '甲'.repeat(81), '乙'),
    標記夾在句子裡: `寫法是 ${BLOCK}`,
    題目裡又有標記: BLOCK.replace('要先修', '[ASN_ASK]\n要先修'),
    選項看不見: ask('哪個？', '甲', '\u200b'),
    題目看不見: ask('\u200b\u2060', '甲', '乙'),
  }
  for (const [name, text] of Object.entries(broken)) {
    assert.equal(splitChoice(text), null, name)
    assert.equal(choicePlain(text), text, name)
  }
})

test('#9068 名單最後一句、通知、引用、通話念出來的都不帶標記', () => {
  assert.equal(withoutQuote(LETTER), FULL)
  assert.ok(!excerptOf(BLOCK).includes('ASN_ASK') && excerptOf(BLOCK).startsWith('要先修哪一個？'))
  const said = callReply({ text: LETTER }).say
  assert.ok(!said.includes('ASN') && said.includes('登入畫面') && said.includes('通知聲音'), said)
})

for (const phone of [false, true]) {
  test(`#9068 ${phone ? '手機' : '電腦'}對話：按一個就送出那一項，只送一次，之後改成選了什麼`, async () => {
    const p = open([them(LETTER)], { phone })
    try {
      await p.settle()
      assert.deepEqual(p.labels(), ['登入畫面', '通知聲音'])
      assert.ok(!p.text().includes('ASN_ASK') && p.text().includes('要先修哪一個？'))
      for (const label of p.labels()) assert.equal(p.text().split(label).length - 1, 1, `還沒選時「${label}」只出現在按鈕上`)
      await Promise.all([p.press('通知聲音'), p.press('登入畫面')])
      assert.deepEqual(p.sent(), [say(2, '通知聲音')])
      p.log.push(me(say(2, '通知聲音')))
      await p.settle()
      assert.deepEqual([p.labels(), p.done()], [[], [t('chat.pick_done', { choice: '通知聲音' })]])
      assert.ok(p.text().includes('登入畫面'))
    } finally { p.m.unmount() }
  })
}

test('#9068 別台用英文介面按的也認得出選了哪一項；直接打字回也收起按鈕', async () => {
  for (const [said, want] of [['Option 2: 通知聲音', t('chat.pick_done', { choice: '通知聲音' })], ['都先不要', askDoneText('answered')], ['我不要通知聲音', askDoneText('answered')]]) {
    const p = open([them(LETTER), me(said)])
    try { await p.settle(); assert.deepEqual([p.labels(), p.done()], [[], [want]], said) } finally { p.m.unmount() }
  }
})

test('#9068 夥伴又列新的一題，舊的收起來，新的照樣能按', async () => {
  const p = open([them(LETTER), them(NEXT, 'c', 3)])
  try {
    await p.settle()
    assert.deepEqual([p.labels(), p.done()], [['現在', '晚上'], [t('chat.pick_closed')]])
  } finally { p.m.unmount() }
})

test('#9068 同樣的選項以前選過，這次按完還沒送到之前也不能再按', async () => {
  const p = open([them(LETTER), me(say(1, '登入畫面')), them(LETTER, 'c', 3)])
  try {
    await p.settle()
    await p.press('登入畫面')
    p.log.push(them('我先看一下', 'd', 4))
    await p.settle()
    await p.press('通知聲音')
    assert.deepEqual(p.sent(), [say(1, '登入畫面')])
  } finally { p.m.unmount() }
})

test('#9068 收到信時的通知：題目和選項都在，標記不帶', async t => {
  const partner = PAL.partnerId, notes = []
  const mail = { id: '00000001-1111-4111-8111-111111111111', from_node: 'W', from_agent: '小明', from_partner_id: partner, to_agent: 'ME', body: LETTER, created_at: new Date(1_770_000_000_000).toISOString() }
  const core = new AsnCore({
    transport: { list: async () => ({ members: [{ id: 'T', agents: [] }, { id: 'W', agents: [{ name: '小明', status: 'idle', cwd_label: 'x', partner_id: partner }] }] }), inbox: async () => ({ messages: [mail] }), ack: async () => {} },
    store: memStore(), selfNode: 'T', windowName: 'ME', now: () => 1_770_000_060_000, pollMs: 1e8, rosterMs: 1e8, localMs: 0, statusPollMs: 1e8, soonGapMs: 5,
  })
  core.on('notify', n => { if (n.kind === 'msg') notes.push(n.line) })
  t.after(() => core.stop())
  await core.start()
  assert.equal(notes.length, 1)
  for (const part of ['要先修哪一個？', '登入畫面', '通知聲音']) assert.ok(notes[0].includes(part), notes[0])
  assert.ok(!notes[0].includes('ASN_ASK'), notes[0])
})

test('#9068 夥伴名單和群組名單的最後一句：看得到題目，標記不帶', () => {
  const partner = lastWordsAt([them(LETTER)]).text
  const [room] = roomItems([{ id: 'r1', name: '群組', last_body: BLOCK, last_from_name: '小寶', last_from_kind: 'ai', last_at: '2026-12-30T00:00:00Z', members: [] }])
  for (const line of [partner, room.last]) assert.ok(line.includes('要先修哪一個？') && !line.includes('ASN_ASK'), line)
})

test('#9068 群組裡、別人寄來的、自己寫的都照文字顯示，不長按鈕', async () => {
  const cases = [
    [[{ ...them(LETTER), who: '小寶', kind: 'person' }], { friend: { id: 'room1', room: true, nick: '群組', status: 'online' } }],
    [[them(LETTER)], { friend: { id: '~u:1', nick: '小寶', status: 'online', person: true } }],
    [[me(LETTER)], {}],
  ]
  for (const [log, extra] of cases) {
    const p = open(log, extra)
    try { await p.settle(); assert.deepEqual(p.labels(), []); assert.match(p.text(), /要先修哪一個？[\s\S]*通知聲音/) } finally { p.m.unmount() }
  }
})

test('#9068 還沒選的時候按念出，題目和每個選項都念得到', async () => {
  const heard = []
  const speakApi = { state: { tts: { key: '', phase: 'idle', error: '' } }, speak: (_, text) => heard.push(text) }
  const p = open([them(LETTER)], { speakApi })
  try { await p.settle(); await p.m.trigger(p.m.find('.spk'), 'click'); assert.deepEqual(heard, [FULL]) } finally { p.m.unmount() }
})

test('#9068 複製、分享整則：標記拿掉，題目和選項都在', async () => {
  const got = { copy: [], share: [] }
  for (const key of ['copy', 'share']) {
    const p = open([them(LETTER)])
    try {
      const clip = p.m.window.navigator.clipboard
      if (clip) clip.writeText = async s => { got.copy.push(s) }
      p.m.window.AsnAndroid = { vibrate() {}, shareText: s => { got.share.push(s); return '{"ok":true}' } }
      await p.settle()
      await p.m.trigger(p.m.find('.msgs .msg .m-body'), 'contextmenu')
      await p.m.trigger(p.m.find(`.msg-menu-item[data-key="${key}"]`), 'click')
      await p.settle()
    } finally { p.m.unmount() }
  }
  assert.deepEqual(got, { copy: [FULL], share: [FULL] })
})

test('#9068 引用這一則：找得到原文，顯示的字不帶標記', () => {
  const shown = quoteShown({ excerpt: excerptOf(LETTER) }, them(LETTER))
  assert.equal(shown.found, true)
  assert.ok(!shown.text.includes('ASN_ASK'), shown.text)
})

test('#9068 只顯示、收不到信的夥伴：看得到選項，按不下去', async () => {
  const p = open([them(LETTER)], { friend: { ...PAL, receivable: false } })
  try {
    await p.settle()
    assert.deepEqual(p.m.findAll('.ask-act button').map(b => b.disabled), [true, true])
    await p.press('登入畫面')
    assert.deepEqual(p.sent(), [])
  } finally { p.m.unmount() }
})

test('#9068 核准信的三個按鈕照舊', async () => {
  const p = open([them(PERM)])
  try { await p.settle(); assert.deepEqual(p.labels(), ['deny', 'all', 'allow'].map(askLabel)) } finally { p.m.unmount() }
})

test('#9229 夥伴的程式反問時寄來的樣子，電腦端和畫面認的是同一種', async () => {
  const { cases } = JSON.parse(await readFile(new URL('../../../shared/test-vectors/ask-back.json', import.meta.url), 'utf8'))
  for (const c of cases) {
    assert.deepEqual(splitChoice(c.owner)?.labels ?? null, c.labels, c.name)
    assert.equal(splitChoice(c.plain), null, c.name)
    assert.equal(c.labels ? choicePlain(c.owner).includes('[ASN_ASK') : c.owner !== c.plain, false, c.name)
  }
})
