import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { GONE_TEXT, goneText } from '../../ui/lib/chat/gone-text.mjs'
import { ROOMS_NEED_LOGIN_TEXT } from '../../ui/lib/mobile/mobile-rooms.mjs'

const hadVue = Object.getOwnPropertyDescriptor(globalThis, 'Vue')
const probe = mountComponent({ render() { return globalThis.Vue.h('i') } })
globalThis.Vue = probe.Vue
const { ChatPane } = await import('../../ui/lib/chat/chatpane.mjs')
probe.unmount()
if (hadVue) Object.defineProperty(globalThis, 'Vue', hadVue); else delete globalThis.Vue

const read = f => fs.readFileSync(new URL(`../../ui/${f}`, import.meta.url), 'utf8')
const shown = props => {
  const m = mountComponent(ChatPane, { friend: null, ...props })
  try { return m.find('.empty-chat').textContent } finally { m.unmount() }
}

test('#7580：名單還沒到寫正在讀取；群組、夥伴各說各的', () => {
  assert.equal(goneText('room:g1', false), GONE_TEXT.loading)
  assert.equal(goneText('Q/p_a', false), GONE_TEXT.loading)
  assert.equal(goneText('room:g1'), GONE_TEXT.room)
  assert.equal(goneText('Q/p_a'), GONE_TEXT.partner)
})

test('#7580：登入失效時別台加的群組本來就讀不到，說要重新登入，不說已經不在群組', () => {
  assert.equal(goneText('room:g1', true, false), ROOMS_NEED_LOGIN_TEXT)
  assert.equal(goneText('room:g1', true, null), GONE_TEXT.room)
  assert.equal(goneText('room:g1', false, false), GONE_TEXT.loading)
  assert.equal(goneText('Q/p_a', true, false), GONE_TEXT.partner)
})

test('#7580：沒有對象時畫的是交進來的那一句，不再寫「朋友」', () => {
  assert.equal(shown({ gone: goneText('room:g1') }), GONE_TEXT.room)
  assert.equal(shown({}), GONE_TEXT.partner)
})

test('#7580：對話視窗照自己的編號與名單到了沒決定那一句，並交給窗格', () => {
  assert.match(read('pages/chat/chat.js'), /const gone = computed\(\(\) => goneText\(id, snap\.value !== null, snap\.value\?\.signedIn, snap\.value\?\.roomsRead, snap\.value\?\.roomsFail\)\)/)
  assert.match(read('pages/chat/chat.html'), /<chat-pane [^>]*:gone="gone"/)
})
