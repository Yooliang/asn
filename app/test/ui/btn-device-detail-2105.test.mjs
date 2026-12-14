import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mountComponent } from '../helpers/render.mjs'
import { withIdentity } from '../helpers/with-identity.mjs'
import { AsnDeviceDetail, AsnDeviceReplace } from '../../ui/parts/device-detail.mjs'

const btnByText = (m, text) => m.findAll('button').find(b => b.textContent.trim() === text)

test('#2105 手機換新電腦卡按鈕走共用 AsnButton：保留次要在左、取代主要在右，沒有 m-btn', async () => {
  const cards = [{ id: 'N1', title: '有一台新的電腦連上了', intro: '「新機」是第一次連上。', candidates: [{ id: 'O1', label: '舊機一', line: '離線中' }], sel: 'O1', explain: '取代後舊機一會移到已移除。', keepLabel: '不是，兩台都留', replaceLabel: '取代 舊機一' }]
  const m = mountComponent(AsnDeviceReplace, { layout: 'stack', cards, state: { busy: '', note: '', error: '' } })
  try {
    await m.nextTick()
    assert.equal(m.findAll('.m-btn').length, 0, '舊 m-btn 不再出現')
    const keep = btnByText(m, '不是，兩台都留'), replace = btnByText(m, '取代 舊機一')
    assert.ok(keep.classList.contains('asn-btn') && keep.classList.contains('lv-secondary'), '保留是次要共用按鈕')
    assert.ok(replace.classList.contains('asn-btn') && replace.classList.contains('lv-primary'), '取代是主要共用按鈕')
    assert.ok(keep.compareDocumentPosition(replace) & 4, '保留在左、取代在右')
    await m.trigger(keep, 'click')
    await m.trigger(replace, 'click')
    assert.deepEqual(m.emitted('keep'), [['N1']])
    assert.deepEqual(m.emitted('replace'), [['N1', 'O1']])
  } finally { m.unmount() }
})

test('#2105 手機設備改名按鈕走共用 AsnButton：取消次要在左、儲存主要 submit 在右，沒有 m-btn', async () => {
  const dev = withIdentity({ key: 'W', label: '工作機', self: false, kind: '電腦', online: true, onlineText: '在線', hidden: false, removed: false, reportedText: '', empty: '', vendors: [] })
  const m = mountComponent(AsnDeviceDetail, { layout: 'stack', dev, renaming: true, nameModel: '工作機二號', renameTexts: { label: '這台設備的名字', hint: '所有設備都會顯示這個名字', save: '儲存', cancel: '取消' } })
  try {
    await m.nextTick()
    assert.equal(m.findAll('.m-btn').length, 0, '舊 m-btn 不再出現')
    const cancel = btnByText(m, '取消'), save = btnByText(m, '儲存')
    assert.ok(cancel.classList.contains('lv-secondary') && cancel.type === 'button', '取消是次要按鈕、不送出表單')
    assert.ok(save.classList.contains('lv-primary') && save.type === 'submit', '儲存是主要 submit 按鈕')
    assert.ok(cancel.compareDocumentPosition(save) & 4, '取消在左、儲存在右')
    await m.trigger(cancel, 'click')
    assert.deepEqual(m.emitted('rename-cancel'), [[]])
  } finally { m.unmount() }
})

test('#2105 device-detail.mjs 原始碼沒有舊 m-btn', () => {
  const src = fs.readFileSync(new URL('../../ui/parts/device-detail.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /m-btn/)
})
