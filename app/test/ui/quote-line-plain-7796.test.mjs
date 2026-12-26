import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { createGroupApi } from '../../ui/lib/rooms/groups.mjs'
import { createRoomHub } from '../../ui/lib/rooms/room-hub.mjs'
import { roomPseudoFriend } from '../../ui/lib/mobile/mobile-rooms.mjs'

const warm = mountComponent({ render: () => null })
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
warm.unmount()

const TABLE = '**比較**\n\n| 欄 | 值 |\n|---|---|\n| 甲 | 1 |'
const HEADS = '先講結論\n## 做法\n照 b.txt'
const REPORT = '**結論：可以**\n- 第一點 `npm test`\n- [說明文件](https://example.com/aaa)'
const LONG = `**${'很長的粗體字'.repeat(20)}**`
const CODE = `跑 \`npm run build ${'--fast '.repeat(20)}\``
const LINK = `看這份 [說明文件](https://example.com/${'a'.repeat(90)})，${'說明'.repeat(20)}`
const WIDE = `${'前言'.repeat(26)}\n\n| 第一欄 | 第二欄 | 第三欄 |\n| :--- | ---: | --- |\n| 甲 | 1 | 2 |`
const PLAIN = ['2 * 3 = 6', '檔名_v2_final', 'a|b', 'a | b 和 c || d', 'C# 與 #7796', '甲 -- 乙']
const LEAK = /\*\*|`|(^|\s)#{1,6}(\s|$)|\|\s*:?-/
const settle = async m => { for (let i = 0; i < 6; i++) await m.nextTick() }
const flat = s => s.replace(/\s+/g, ' ').trim()
const excerptSent = s => [...flat(s)].slice(0, 80).join('')
const quoteOf = m => { const q = m.findAll('.quote').at(-1); return { line: q.querySelector('span').textContent, tip: q.getAttribute('title').replace('跳到原訊息：', '') } }

const PAL = { id: 'M1/p1', node: 'M1', agent: 'a1', nick: '審稿', engine: 'claude', status: 'idle', partnerId: 'p_' + '1'.repeat(20) }
async function pal(log) {
  let props = null
  const m = mountComponent(ChatPane, V => (props = V.reactive({ friend: PAL, me: { nick: '我', status: 'online' }, log, noBar: true, active: true })))
  await settle(m)
  const vm = m.container._vnode.component.subTree.component.proxy
  return Object.assign(m, { props, vm, reply: async i => { vm.startReply(props.log[i], i); await settle(m) }, bar: () => m.find('.reply-bar-text').textContent })
}

const G = 'g0123456789ab', ME = { key: '~u:u1', label: '我', member_kind: 'human', mine: true }, AI = { key: 'W~甲', label: '甲', member_kind: 'ai', mine: true }
async function group(body, { hidden = false, attachments } = {}) {
  const at = '2026-12-26T00:00:00Z'
  const first = { seq: 1, body, from: AI.key, from_kind: 'ai', at, attachments, reply_to: null }
  const second = { seq: 2, body: `↩ 回覆 甲：${excerptSent(body)}\n照這則做`, from: ME.key, from_kind: 'human', relation: 'mine', at, reply_to: { seq: 1, from: AI.key, from_kind: 'ai', from_label: '甲', excerpt: excerptSent(body) } }
  const invoke = async cmd => {
    if (cmd === 'relay_rooms') return { rooms: [{ id: G, name: '小組', last_seq: 2, mine: [{ member: ME.key, unread: 0 }], members: [ME, AI] }], left_rooms: [] }
    if (cmd !== 'relay_room_read') return {}
    return { messages: hidden ? [second] : [first, second], last_seq: 2 }
  }
  const hub = createRoomHub({ invoke, groupApi: createGroupApi(invoke), selfNode: 'T', windowName: 'w', photos: true, visible: () => true })
  await hub.open(G)
  let props = null
  const m = mountComponent(ChatPane, V => (props = V.reactive({ friend: roomPseudoFriend(hub.rowOf(G)), log: hub.view(G), active: true, noBar: true })))
  await settle(m)
  return Object.assign(m, { props, first })
}

for (const [what, body, want] of [
  ['表格', TABLE, '比較 欄 值 甲 1'],
  ['不在開頭的標題', HEADS, '先講結論 做法 照 b.txt'],
  ['粗體、項目、程式碼、連結', REPORT, '結論：可以 第一點 npm test 說明文件'],
]) {
  test(`#7796 一對一按回覆，訊息有${what}：輸入框上面、送出後的引用列都沒有符號，送出去的引用照舊`, async () => {
    const m = await pal([{ k: 'them', text: body, t: 1 }])
    try {
      await m.reply(0)
      assert.equal(m.bar(), `回覆 審稿：${want}`)
      m.vm.draft = '好'
      m.vm.send()
      await settle(m)
      const [sent] = m.emitted('send').at(-1)
      const raw = flat(body), cut = [...raw].length > 40 ? `${[...raw].slice(0, 40).join('')}…` : raw
      assert.equal(sent, `↩ 回覆 審稿：${cut}\n好`)
      m.props.log = [...m.props.log, { k: 'me', text: sent, t: 2 }]
      await settle(m)
      assert.deepEqual(quoteOf(m), { line: want, tip: want })
      assert.equal(m.props.log[1].text, sent)
    } finally { m.unmount() }
  })

  test(`#7796 群組引用列，訊息有${what}：原訊息看得到或太舊沒載入，都沒有符號`, async () => {
    for (const hidden of [false, true]) {
      const m = await group(body, { hidden })
      try {
        const { line, tip } = quoteOf(m)
        assert.equal(line, tip)
        if (hidden) assert.doesNotMatch(line, LEAK)
        else assert.equal(line, want)
        if (hidden && what !== '粗體、項目、程式碼、連結') assert.equal(line, want)
      } finally { m.unmount() }
    }
  })
}

for (const [what, body, start] of [['粗體', LONG, '很長的粗體字很長'], ['程式碼', CODE, '跑 npm run build --fast'], ['連結', LINK, '看這份 說明文件'], ['表格', WIDE, '前言前言']]) {
  test(`#7796 群組引用列，後台給的 80 字剛好切在${what}裡：不露符號`, async () => {
    for (const hidden of [false, true]) {
      const m = await group(body, { hidden })
      try {
        const { line } = quoteOf(m)
        assert.doesNotMatch(line, LEAK)
        assert.doesNotMatch(line, /example\.com/)
        assert.ok(line.startsWith(start), line)
      } finally { m.unmount() }
    }
  })
}

test('#7796 一般文字的引用照原樣：一對一、群組、原訊息還沒載入都一樣', async () => {
  for (const s of PLAIN) {
    const one = await pal([{ k: 'them', text: s, t: 1 }, { k: 'me', text: `↩ 回覆 審稿：${s}\n好`, t: 2 }])
    try {
      await one.reply(0)
      assert.equal(one.bar(), `回覆 審稿：${s}`)
      assert.equal(quoteOf(one).line, s)
    } finally { one.unmount() }
    for (const hidden of [false, true]) {
      const m = await group(s, { hidden })
      try { assert.equal(quoteOf(m).line, s) } finally { m.unmount() }
    }
  }
})

test('#7796 引用的短句剛好是另一則的開頭：引用列仍是那一句，不換成另一則', async () => {
  const m = await pal([{ k: 'them', text: '好', t: 1 }, { k: 'them', text: '好的，我先看第三頁', t: 2 }, { k: 'me', text: '↩ 回覆 審稿：好\n謝謝', t: 3 }])
  try { assert.equal(quoteOf(m).line, '好') } finally { m.unmount() }
})

test('#7796 往前載到原訊息以後，引用列改用原訊息算', async () => {
  const quoted = { k: 'me', text: `↩ 回覆 審稿：${flat(REPORT).slice(0, 40)}…\n好`, t: 9 }
  const m = await pal([quoted])
  try {
    assert.equal(quoteOf(m).line, '結論：可以 - 第一點 npm test - 說明文件…')
    m.props.log = [{ k: 'them', text: REPORT, t: 1 }, ...m.props.log]
    await settle(m)
    assert.equal(quoteOf(m).line, '結論：可以 第一點 npm test 說明文件')
  } finally { m.unmount() }
})

test('#7796 引用帶檔案的群組訊息：原訊息看得到時照樣寫檔名', async () => {
  const body = '〔檔案〕報表.txt\n**改好了**\n- 第三頁'
  const m = await group(body, { attachments: [{ id: '0f8fad5b-d9cb-469f-a165-70867728950e', name: '報表.txt', kind: 'file', mime: 'text/plain', bytes: 3 }] })
  try {
    assert.doesNotMatch(m.props.log[0].text, /〔檔案〕/)
    assert.equal(quoteOf(m).line, '〔檔案〕報表.txt 改好了 第三頁')
  } finally { m.unmount() }
})

test('#7796 對話裡有很多則引用時，來一則新訊息不會每一則都重找一次原訊息', async () => {
  let looked = 0
  const first = { k: 'them', t: 1, get text() { looked++; return REPORT } }
  const m = await pal([first, ...Array.from({ length: 60 }, (_, i) => ({ k: 'me', text: `↩ 回覆 審稿：${flat(REPORT).slice(0, 40)}…\n第 ${i} 則`, t: i + 2 }))])
  try {
    assert.equal(quoteOf(m).line, '結論：可以 第一點 npm test 說明文件')
    looked = 0
    m.props.log = [...m.props.log, { k: 'them', text: '收到', t: 99 }]
    await settle(m)
    assert.ok(looked > 0 && looked < 60, `重讀了 ${looked} 次`)
  } finally { m.unmount() }
})
