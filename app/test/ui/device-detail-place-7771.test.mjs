import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { SettingsPanel } from '../../ui/lib/settings/settings-panel.mjs'
import { buildDeviceTree } from '../../ui/lib/device/device-tree.mjs'

const NOW = Date.parse('2026-12-25T06:00:00+08:00')
const devices = () => buildDeviceTree({
  friends: [], nodeOrder: ['H', 'Q', 'R'], selfNode: 'H', now: NOW, version: '0.4.15',
  machines: { H: { platform: 'linux' }, Q: { platform: 'linux' }, R: { platform: 'linux' } },
  nodeNames: { Q: 'Office-PC', R: 'Lab-PC' }, nodeFacts: { Q: { createdMs: NOW - 86_400_000, seenMs: NOW }, R: { createdMs: NOW - 86_400_000, seenMs: NOW } },
})
const settle = async m => { for (let i = 0; i < 4; i++) { await new Promise(r => setTimeout(r, 0)); await m.nextTick() } }
const page = layout => {
  let props
  const m = mountComponent(SettingsPanel, Vue => (props = Vue.reactive({ st: { devices: devices(), accounts: {} }, meAv: '', catKey: 'devices', phone: layout === 'stack', layout, dev: '' })))
  const go = async key => { props.dev = key; await settle(m) }
  return { ...m, go }
}
const button = (m, text) => m.findAll('button').find(b => b.textContent.trim() === text)

for (const layout of ['split', 'stack']) {
  test(`#7771 ${layout}：進設備詳情從最上面開始，返回時清單在原來的位置`, async () => {
    const m = page(layout)
    try {
      const box = m.find('.settings').parentElement
      box.scrollTop = 320
      await m.go('R')
      assert.match(m.find('.settings').textContent, /改名/)
      assert.equal(box.scrollTop, 0)
      box.scrollTop = 90
      await m.go('')
      assert.equal(box.scrollTop, 320)
    } finally { m.unmount() }
  })

  test(`#7771 ${layout}：按改名，游標直接在框裡、舊名字選起來、儲存鈕捲到看得見`, async () => {
    const m = page(layout)
    const seen = []
    m.window.HTMLElement.prototype.scrollIntoView = function (o) { seen.push([this.tagName, o?.block]) }
    try {
      await m.go('R')
      await m.trigger(button(m, '改名'), 'click'); await settle(m)
      const el = m.document.activeElement
      assert.deepEqual([el.tagName, el.selectionEnd - el.selectionStart > 0, el.selectionEnd - el.selectionStart === el.value.length], ['INPUT', true, true])
      assert.deepEqual(seen, [['FORM', 'nearest']])
    } finally { m.unmount() }
  })

  test(`#7771 ${layout}：按永久移除，問要不要移除的那一塊捲到看得見`, async () => {
    const m = page(layout)
    const seen = []
    m.window.HTMLElement.prototype.scrollIntoView = function (o) { seen.push([this.textContent.includes('Lab-PC'), o?.block]) }
    try {
      await m.go('R')
      await m.trigger(button(m, '永久移除'), 'click'); await settle(m)
      assert.deepEqual(seen, [[true, 'nearest']])
    } finally { m.unmount() }
  })
}
