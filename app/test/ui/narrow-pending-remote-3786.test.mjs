import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'
import { NARROW_CHAT_PANE_PROPS } from '../../ui/lib/roster/narrow-chat-view.mjs'
import { pendingFriend } from '../../ui/lib/partner/partner.mjs'
import { TERM_KEYS, findNumberedOptions } from '../../ui/lib/term/term-keys.mjs'
import { confirmKindOf, confirmNoteOf } from '../../ui/lib/notice/confirm-kind.mjs'
import { INPUT_TEXT } from '../../ui/lib/term/term-remote-input.mjs'

const TRUST = fs.readFileSync(new URL('../../src-tauri/tests/fixtures/term-screens/claude-trust-folder.txt', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const sentKeys = []
const mode = { screen: '', refuse: '' }
const SCREEN = fs.readFileSync(new URL('../../src-tauri/tests/fixtures/term-screens/claude-permission-bash.txt', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
const { RemoteOpen } = await import('../../ui/lib/term/open-wait-pane.mjs')
const Frame = { props: ['name'], emits: ['screen', 'refused'], setup: (_, { emit, expose }) => { expose({ sendKey: seq => { sentKeys.push(seq) } }); probe.Vue.onMounted(() => { emit('screen', { text: mode.screen || SCREEN, cols: 80 }); if (mode.refuse) emit('refused', mode.refuse) }); return () => probe.Vue.h('i', { class: 'frame-stub' }) } }
RemoteOpen.components = { RemoteView: Frame, RemoteInput: Frame }
after(() => {
  probe.unmount()
  if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue
})

const tick = async m => { for (let i = 0; i < 6; i++) { await new Promise(done => setTimeout(done, 0)); await m.nextTick() } }
const remote = { ...pendingFriend({ node: 'n2', device: '大機', name: '小乙', profileId: 'claude', mode: 'window', launchDisplay: 'foreground', t0: 1 }), stuck: 'trust', gaveUp: false, firstNotSent: false }
const hub = { readyFor: async () => {}, subscribe: () => () => {} }
const apis = () => ({ remoteViewApi: { available: async () => true, start: async () => ({ id: 'v1', expires_s: 600 }), pause: async () => {}, stop: async () => {} }, remoteInputApi: { start: async () => ({ id: 'i1', expires_s: 120 }), send: async () => {}, pause: async () => {}, stop: async () => {} } })

async function mountNarrow(narrow, input = true) {
  const m = mountComponent(ChatPane, V => V.reactive({ friend: remote, log: [], active: true, selfNode: 'n1', eventHub: hub, termViewApi: { pane: async () => null, notices: async () => [] }, ...apis(), ...(input ? {} : { remoteInputApi: null }), ...(narrow ? NARROW_CHAT_PANE_PROPS : {}) }), { globals: { emo: s => s } })
  await tick(m)
  return m
}

test('窄版：點進開在別台的開啟中那一列，右邊有「終端」；開了看畫面就有現成的按鍵區（含數字鈕），電腦寬版沒有', async () => {
  for (const narrow of [true, false]) {
    const m = await mountNarrow(narrow)
    try {
      const btn = m.findByText('終端')
      assert.ok(btn && !btn.disabled, `終端鈕要在而且能按（${narrow ? '窄版' : '寬版'}）`)
      assert.ok(m.container.textContent.includes('等你回答：信任資料夾'))
      assertNoEl(m, '.m-term-keys', '還沒開看畫面不放按鍵列')
      await m.trigger(btn, 'click')
      await tick(m)
      assert.ok(m.findByText('打字'), '看畫面時有打字鈕')
      await tick(m)
      const nums = findNumberedOptions(SCREEN)
      assert.ok(nums.length >= 2, '真畫面本身要有編號選項')
      if (narrow) {
        const keys = m.findAll('.m-term-keys .m-term-key')
        assert.deepEqual(keys.slice(0, TERM_KEYS.length).map(k => k.textContent.trim()), TERM_KEYS.map(k => k.label), '窄版接現成的按鍵區（#2738）：上、下、Esc、Enter')
        assert.ok(m.findAll('.m-term-keys .m-term-sub').some(k => /^\d/.test(k.textContent.trim())), '畫面上有編號選項就多出數字鈕')
        assert.ok(m.find('.m-term-copy'), '有複製畫面文字')
      } else assertNoEl(m, '.m-term-keys', '寬版維持原樣：不放按鍵區')
    } finally { m.unmount() }
  }
})

const callsSendKey = src => /\bsendKey\s*\??\.?\s*\(/.test(src)

test('掃描要抓得到各種寫法的送鍵呼叫：舊的寫法抓不到，新的抓得到', () => {
  const samples = ['rin.value?.sendKey?.(k.seq)', 'x.sendKey(1)', 'sendKey?.(a)', 'this.rin.sendKey ?. (a)']
  for (const t of samples) assert.equal(callsSendKey(t), true, t)
  assert.equal(samples.filter(t => /sendKey\(/.test(t)).length, 1, '舊的掃描只抓得到一般寫法，漏掉 ?.( 這類')
  assert.equal(callsSendKey('const sendKeys = []'), false)
})

test('按鍵區只接現成的一套：新程式沒有另寫按鍵列，送鍵只出現在使用者點下去的那一處', () => {
  const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')
  const pane = read('lib/term/open-wait-pane.mjs')
  assert.doesNotMatch(pane, /TERM_KEYS|m-term-keys|numberKeys|findNumberedOptions/)
  assert.match(read('lib/chat/chatpane/template.mjs'), /<template #keys="k"><term-key-area v-if="noBar" :number-key-list="numberKeyList"[^>]*@press="k\.press"/)
  assert.equal((read('lib/chat/chatpane/template.mjs').match(/m-term-keys/g) ?? []).length, 0)
  assert.equal((read('lib/term/term-key-area.mjs').match(/m-term-keys/g) ?? []).length, 1)
  const pressBody = /const press = k => \{[\s\S]*?\n    \}/.exec(pane)[0]
  assert.equal(callsSendKey(pressBody), true, '使用者點了才送的那一處')
  assert.match(pressBody, /if \(!k\?\.seq \|\| !props\.typeOk\) return/)
  const rest = [pane.replace(pressBody, ''), read('lib/launch/open-wait.mjs'), read('lib/launch/stuck-where.mjs'), read('lib/partner/partner.mjs')].join('\n')
  assert.equal(callsSendKey(rest), false, '除了點下去那一處，沒有任何地方送鍵')
  assert.doesNotMatch(rest, /\bsendLine\b/)
})

test('窄版真的點一顆鍵：走到送給那台視窗的那一步；沒有點就一顆都沒送', async () => {
  sentKeys.length = 0
  const m = await mountNarrow(true)
  try {
    await m.trigger(m.findByText('終端'), 'click')
    await tick(m)
    assert.deepEqual(sentKeys, [], '開了看畫面也不會自己按任何鍵')
    await m.trigger(m.find('.m-term-keys .k-enter'), 'click')
    await tick(m)
    assert.deepEqual(sentKeys, ['\r'], '點 Enter 就送一個 Enter')
    await m.trigger(m.find('.m-term-keys .k-down'), 'click')
    await tick(m)
    assert.deepEqual(sentKeys, ['\r', '\x1b[B'])
  } finally { m.unmount() }
})

test('停在確認畫面：窄版暫時列也有說明要選哪一項，跟對話窗格同一句；不是確認畫面就沒有', async () => {
  const kind = confirmKindOf(TRUST)
  assert.ok(kind, '真畫面要判得出是確認畫面')
  for (const narrow of [true, false]) {
    mode.screen = TRUST
    const m = await mountNarrow(narrow)
    try {
      assert.ok(!m.container.textContent.includes(confirmNoteOf(kind)), '還沒開看畫面不放')
      await m.trigger(m.findByText('終端'), 'click')
      await tick(m)
      assert.ok(m.container.textContent.includes(confirmNoteOf(kind)), '說明要選哪一項')
    } finally { m.unmount(); mode.screen = '' }
  }
  const m = await mountNarrow(true)
  try {
    await m.trigger(m.findByText('終端'), 'click')
    await tick(m)
    assert.ok(!m.container.textContent.includes(confirmNoteOf(kind)), '普通畫面沒有說明')
  } finally { m.unmount() }
})

test('打字被拒：打字鈕與按鍵區都灰掉並寫白話原因，關掉重開才再試', async () => {
  const reason = '那台沒有開「允許遠端在這台打字」'
  for (const narrow of [true, false]) {
    const m = await mountNarrow(narrow)
    try {
      await m.trigger(m.findByText('終端'), 'click')
      await tick(m)
      mode.refuse = reason
      await m.trigger(m.findByText('打字'), 'click')
      await tick(m)
      assert.equal(m.findByText('打字').disabled, true, '被拒之後灰掉')
      assert.ok(m.container.textContent.includes(INPUT_TEXT.refused(reason)), '白話原因')
      assert.ok(m.container.textContent.includes('它在問要不要信任這個資料夾。' + INPUT_TEXT.refused(reason)), '先講它在問什麼，再接被拒原因')
      assert.ok(!m.container.textContent.includes('直接在下面的畫面回答'), '不再叫人在下面回答')
      if (narrow) assert.ok(m.findAll('.m-term-keys .m-term-key').every(k => k.disabled), '按鍵區也灰')
      sentKeys.length = 0
      if (narrow) { await m.trigger(m.find('.m-term-keys .k-enter'), 'click'); await tick(m); assert.deepEqual(sentKeys, [], '灰掉的鍵點了也不送') }
      mode.refuse = ''
      await m.trigger(m.findByText('終端'), 'click')
      await m.trigger(m.findByText('終端'), 'click')
      await tick(m)
      assert.equal(m.findByText('打字').disabled, false, '關掉重開後再試')
    } finally { m.unmount(); mode.refuse = '' }
  }
})

test('遠端不能打字：窄版按鍵區每顆灰掉、打字鈕灰掉，說明寫在上面；寬版同樣打字鈕灰掉；能打字時按得了', async () => {
  for (const narrow of [true, false]) {
    for (const input of [true, false]) {
      const m = await mountNarrow(narrow, input)
      try {
        await m.trigger(m.findByText('終端'), 'click')
        await tick(m)
        const typeBtn = m.findByText('打字')
        const keys = m.findAll('.m-term-keys .m-term-key')
        if (input) assert.equal(typeBtn?.disabled, false)
        else {
          assert.equal(typeBtn?.disabled, true, '打字鈕灰掉')
          assert.ok(m.container.textContent.includes('這裡不能在那台打字，只能看畫面'), '白話說明')
        }
        if (narrow) {
          assert.ok(keys.length >= TERM_KEYS.length)
          assert.ok(keys.every(k => k.disabled === !input), `按鍵區${input ? '可按' : '全灰'}`)
        } else assert.equal(keys.length, 0)
      } finally { m.unmount() }
    }
  }
})
