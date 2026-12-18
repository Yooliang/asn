import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createKeyAcrossLayouts, holdsNewKey } from '../../ui/lib/roster/key-layout.mjs'
import { createNarrowLeaveAsk, narrowLeaveState } from '../../ui/lib/roster/narrow-leave-ask.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { createCloudClaim } from '../../ui/lib/account/cloud-claim.mjs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const FAKE_KEY = 'TEST-KEY-0000'
const settle = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)) }

const fakeApi = create => ({
  list: async () => ({ nodes: [] }),
  create: create ?? (async () => ({ id: 'C9', name: '雲端代理', key: FAKE_KEY })),
  revoke: async () => ({}),
})

async function shell({ start = 'narrow', desktop = false, create } = {}) {
  const box = {}
  const Host = {
    components: { SettingsPanel },
    setup() {
      const { reactive, ref, watch, nextTick } = globalThis.Vue
      const askSt = reactive(narrowLeaveState())
      const leave = createNarrowLeaveAsk({ st: askSt, open: () => true })
      const claim = createCloudClaim({ api: fakeApi(create), reactive, status: async () => ({ signed_in: true }) })
      const wide = ref(start === 'wide')
      const narrowOpen = ref(start === 'narrow')
      const wideOpen = ref(start === 'wide')
      const narrowCloudKey = leave.setKey
      const wideCloudKey = desktop ? null : has => leave.setKey(has, () => { void claim.add.leave() })
      const hasKey = () => Boolean(claim.add.state.secret)
      const keepKey = createKeyAcrossLayouts({
        watch, nextTick, isWide: () => wide.value, holding: () => holdsNewKey(claim.add.state),
        hasKey, gone: () => leave.setKey(false),
        toWide: () => { wideCloudKey?.(hasKey()); wideOpen.value = true },
        toNarrow: () => { narrowCloudKey(hasKey()); narrowOpen.value = true },
      })
      const rotate = () => {
        wide.value = !wide.value
        if (wide.value) narrowOpen.value = false
      }
      Object.assign(box, { leave, claim, wide, narrowOpen, wideOpen, rotate })
      return { claim, wide, narrowOpen, wideOpen, narrowCloudKey, wideCloudKey, keepKey, st: { devices: [] } }
    },
    template: `<div>
      <section class="t-narrow" v-if="!wide"><settings-panel v-if="narrowOpen" :st="st" cat-key="devices" me-av="" :cloud-claim="claim" :cloud-key="narrowCloudKey" :keep-key="keepKey"></settings-panel></section>
      <section class="t-wide"><settings-panel v-if="wideOpen" :st="st" cat-key="devices" me-av="" :cloud-claim="claim" :cloud-key="wideCloudKey" :keep-key="keepKey"></settings-panel></section>
    </div>`,
  }
  const m = mountComponent(Host)
  await settle()
  const press = async sel => {
    const b = m.find(sel)
    assert.ok(b, `找不到 ${sel}`)
    await m.trigger(b, 'click')
    await settle()
  }
  const toKeyPage = async () => {
    await press('.ad-add-agent')
    await press('.ad-way-password')
    await press('.ad-make')
  }
  const withKey = async () => {
    await toKeyPage()
    assert.equal(m.find('.ad-secret').value, FAKE_KEY, '金鑰真的在畫面上')
  }
  const rotate = async () => { box.rotate(); await settle() }
  const keyIn = side => m.find(`.t-${side} .ad-secret`)?.value ?? null
  return { m, box, press, toKeyPage, withKey, rotate, keyIn, done: () => m.unmount() }
}

for (const desktop of [false, true]) {
  const who = desktop ? '電腦' : '手機'

  test(`#3186 ${who}金鑰顯示中窄轉寬再轉回：金鑰跟到新版面，不丟、不重發`, async () => {
    const s = await shell({ desktop })
    try {
      await s.withKey()
      await s.rotate()
      assert.equal(s.keyIn('wide'), FAKE_KEY, '寬版看得到同一把')
      assert.equal(s.box.claim.add.state.secret?.key, FAKE_KEY)
      assert.equal(s.box.leave.needs(), true, '離開前仍要問')
      await s.rotate()
      assert.equal(s.keyIn('narrow'), FAKE_KEY, '轉回窄版還在')
      assert.equal(s.box.leave.needs(), true)
    } finally { s.done() }
  })

  test(`#3186 ${who}金鑰顯示中寬轉窄再轉回：窄版面板收掉時不把金鑰丟掉`, async () => {
    const s = await shell({ start: 'wide', desktop })
    try {
      await s.withKey()
      await s.rotate()
      assert.equal(s.keyIn('narrow'), FAKE_KEY)
      await s.rotate()
      assert.equal(s.keyIn('wide'), FAKE_KEY)
      assert.equal(s.box.claim.add.state.listMsg, '', '沒有「已丟棄」')
    } finally { s.done() }
  })

  test(`#3186 ${who}轉向之後自己離開設備頁：金鑰照舊丟掉，返回確認也收掉`, async () => {
    const s = await shell({ desktop })
    try {
      await s.withKey()
      await s.rotate()
      s.box.wideOpen.value = false
      await settle()
      assert.equal(s.box.claim.add.state.secret, null)
      assert.equal(s.box.leave.needs(), false, '金鑰沒了就不能再問要不要離開')
    } finally { s.done() }
  })
}

test('#3186 建立中就轉向：建好的金鑰在新版面出現', async () => {
  let release
  const gate = new Promise(r => { release = r })
  const s = await shell({ create: async () => { await gate; return { id: 'C9', name: '雲端代理', key: FAKE_KEY } } })
  try {
    await s.toKeyPage()
    assertNoEl(s.m, '.ad-secret')
    await s.rotate()
    release()
    await settle()
    assert.equal(s.keyIn('wide'), FAKE_KEY)
  } finally { s.done() }
})

test('#3186 守門：名單頁兩個設定面板都交給同一個判斷，寬版走開設備頁的函式', () => {
  const html = read('../../ui/pages/list/list.html')
  assert.match(html, /<settings-panel v-if="narrowSet\.panel"[^\n]*:keep-key="keepKey"/)
  assert.match(html, /<settings-panel :title="panelTitle\(k, ui\.panel\[k\]\)"[^\n]*:keep-key="keepKey"/)
  const js = read('../../ui/pages/list/list.js')
  assert.match(js, /createKeyAcrossLayouts\(\{[\s\S]*?isWide: \(\) => paneOnly\.value === ''[\s\S]*?showDeviceSettings\(\)/)
  assert.match(js, /cloudClaim, wideCloudKey, keepKey,/)
})
