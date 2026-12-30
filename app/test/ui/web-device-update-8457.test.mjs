import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setHost } from '../../ui/lib/core/host.mjs'
import { createWebHost } from '../../ui/lib/web/web-host.mjs'
import { mountComponent } from '../helpers/render.mjs'

const box = new Map()
const asked = []
const web = createWebHost({ storage: { getItem: k => box.get(k) ?? null, setItem: (k, v) => box.set(k, v), removeItem: k => box.delete(k) } })
setHost({ ...web, invoke: (cmd, args) => { asked.push(cmd); return web.invoke(cmd, args) } })
const { useDevicePane } = await import('../../ui/lib/device/use-device-pane.mjs')
const { AsnDeviceDetail } = await import('../../ui/parts/device-detail.mjs')

const device = (o = {}) => ({ key: 'Q', label: '書房電腦', online: true, onlineText: '在線', self: false, phone: false, cloud: false, platform: 'windows', asnVersion: '0.4.10', buddies: [], vendors: [], identity: { title: '書房電腦', rows: [], lines: [], facts: [] }, ...o })
const show = async dev => {
  const Host = {
    components: { AsnDeviceDetail },
    setup() {
      const { computed, reactive, ref } = globalThis.Vue
      const rel = reactive({ phase: 'ready', at: Date.now(), entries: [{ version: '0.4.19', date: '2026-12-20', lines: ['x'], platforms: ['官網', 'Play'] }] })
      return { dev, pane: useDevicePane({ panel: computed(() => ({ catKey: 'devices', dev: dev.key })), viewing: ref(true), deviceTree: ref([dev]), openChat: () => {}, rel, feed: ref(null), loadRel: async () => {} }) }
    },
    template: '<div><asn-device-detail layout="stack" :dev="dev" :asn-update="pane.devUpdate"></asn-device-detail></div>',
  }
  const m = mountComponent(Host)
  for (let i = 0; i < 10; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() }
  const card = m.findAll('h4.m-dv-sech').find(h => h.textContent.trim() === 'ASN').nextElementSibling
  const out = { text: card.textContent, buttons: [...card.querySelectorAll('.m-dv-btns .asn-btn, .m-dv-devname button')].map(b => b.textContent.trim()).filter(x => x !== '?' && x !== '？') }
  m.unmount()
  return out
}

test('#8457 網頁版看還沒更新的電腦：寫請在那台電腦上更新，不寫讀不到、也不去問遠端更新的狀態', async () => {
  const pc = await show(device())
  assert.match(pc.text, /有新版 0\.4\.19/)
  assert.match(pc.text, /請在那台電腦上更新/)
  assert.doesNotMatch(pc.text, /讀不到/)
  assert.deepEqual(asked.filter(c => c.startsWith('update_remote')), [])
  assert.doesNotMatch((await show(device({ asnVersion: '0.4.19' }))).text, /請在那台電腦上更新|讀不到/)
})
