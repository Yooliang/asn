import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createProjectMenu } from '../../ui/lib/roster/project-menu.mjs'
import { EMPTY_PROJECTS, NEW_PROJECT_KEY, PROJECT_NAME_TAKEN_TEXT, addProject, moveToProject, projectName, projectOf, projectView } from '../../ui/lib/roster/projects.mjs'
import { AsnProjectDlg, AsnProjectMenu } from '../../ui/parts/project-dialogs.mjs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import fs from 'node:fs'

const vue = createRequire(import.meta.url)('vue')
const chat = 'H/p_00000000000000000001'
const rig = (start = EMPTY_PROJECTS) => {
  const projects = vue.ref(start), fails = []
  const m = createProjectMenu({ vue, projects, view: vue.computed(() => projectView(projects.value, [])), fail: t => fails.push(t) })
  return { ...m, projects, fails }
}
const two = () => { let s = addProject(EMPTY_PROJECTS, 'ASN', { id: 'asnasn', at: 1 }).state; s = addProject(s, '客戶', { id: 'client', at: 2 }).state; return moveToProject(s, chat, 'asnasn', 3).state }

test('移到專案：列出專案、未分類、新增專案，目前那個打勾；選了就搬過去', () => {
  const m = rig(two())
  m.openPick(chat, { x: 10, y: 20 })
  assert.deepEqual(m.items.value.map(i => [i.label, i.checked === true]), [['ASN', true], ['客戶', false], ['未分類', false], ['新增專案…', false]])
  m.pick('client')
  assert.equal(m.menu.value, null)
  assert.equal(projectOf(m.projects.value, chat), 'client')
  m.openPick(chat, { x: 0, y: 0 }); m.pick('')
  assert.equal(projectOf(m.projects.value, chat), '')
})

test('新增專案：當場輸入名字，建好就把這則放進去；名字不行就留在框裡說原因', () => {
  const m = rig(two())
  m.openPick(chat, { x: 0, y: 0 }); m.pick(NEW_PROJECT_KEY)
  assert.deepEqual([m.dlg.open, m.dlg.kind], [true, 'add'])
  m.dlg.name = 'asn'; m.submit()
  assert.deepEqual([m.dlg.open, m.dlg.error], [true, PROJECT_NAME_TAKEN_TEXT])
  m.dlg.name = '新的'; m.submit()
  assert.equal(m.dlg.open, false)
  assert.equal(projectName(m.projects.value, projectOf(m.projects.value, chat)), '新的')
})

test('專案標題：改名、刪除；刪除前說會有幾則回到未分類', () => {
  const m = rig(two())
  m.openHead('asnasn', { clientX: 5, clientY: 6 })
  assert.deepEqual([m.menu.value.title, m.menu.value.at, m.items.value.map(i => i.key)], ['ASN', { x: 5, y: 6 }, ['rename', 'remove']])
  m.pick('rename'); assert.equal(m.dlg.name, 'ASN'); m.dlg.name = '改了'; m.submit()
  assert.equal(projectName(m.projects.value, 'asnasn'), '改了')
  m.openHead('asnasn', {}); m.pick('remove')
  assert.deepEqual([m.dlg.kind, m.dlg.count, m.dlg.name], ['remove', 1, '改了'])
  m.submit()
  assert.equal(m.projects.value.projects.some(p => p.id === 'asnasn'), false)
  assert.equal(projectOf(m.projects.value, chat), '')
})

test('放不進去時在頁面上說原因', () => {
  const m = rig(two())
  m.openPick('notice:main', { x: 0, y: 0 }); m.pick('client')
  assert.equal(m.fails.length, 1)
})

test('選單：打開焦點在目前那個，上下鍵走、Esc 關；點外面也關', async () => {
  const m = mountComponent(AsnProjectMenu, { title: '移到專案', radio: true, at: { x: 1, y: 2 }, items: [{ key: 'a', label: '甲', checked: false }, { key: 'b', label: '乙', checked: true }, { key: '', label: '未分類', checked: false }, { key: NEW_PROJECT_KEY, label: '新增專案…' }] })
  try {
    await globalThis.Vue.nextTick(); await globalThis.Vue.nextTick()
    const btns = m.findAll('button')
    assert.deepEqual(btns.map(b => [b.getAttribute('role'), b.getAttribute('aria-checked')]), [['menuitemradio', 'false'], ['menuitemradio', 'true'], ['menuitemradio', 'false'], ['menuitem', null]])
    assert.ok(m.document.activeElement === btns[1])
    await m.trigger(btns[1], 'keydown', { key: 'ArrowDown' })
    assert.ok(m.document.activeElement === btns[2])
    await m.trigger(btns[2], 'keydown', { key: 'Home' })
    await m.trigger(btns[0], 'keydown', { key: 'ArrowUp' })
    assert.ok(m.document.activeElement === btns[3])
    await m.trigger(btns[2], 'click')
    assert.deepEqual(m.emitted('pick'), [['']])
    await m.trigger(btns[3], 'keydown', { key: 'Escape' })
    await m.trigger(m.document.body, 'pointerdown')
    assert.equal(m.emitted('close').length, 2)
  } finally { m.unmount() }
})

test('對話框：刪除寫幾則回到未分類；新增按 Enter 送出、錯誤寫在框裡', async () => {
  const del = mountComponent(AsnProjectDlg, { dlg: { open: true, kind: 'remove', name: 'ASN', count: 3, error: '' } })
  try {
    assert.match(del.document.body.textContent, /刪掉專案「ASN」？裡面的 3 個對話會回到「未分類」，對話與往來記錄都不會動。/)
    assertNoEl(del.document.body, 'input')
  } finally { del.unmount() }
  const add = mountComponent(AsnProjectDlg, { dlg: { open: true, kind: 'add', name: '', count: 0, error: '已經有同名的專案，換個名字。' } })
  try {
    const input = add.document.body.querySelector('input')
    assert.ok(add.document.activeElement === input)
    assert.match(add.document.body.textContent, /已經有同名的專案/)
    await add.trigger(input, 'keydown', { key: 'Enter' })
    assert.equal(add.emitted('submit').length, 1)
  } finally { add.unmount() }
})

test('夥伴和群組兩份選單都有「移到專案」，通知和啟動中的列沒有；專案標題接右鍵與長按', () => {
  const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8')
  assert.match(html, /v-if="isProjectChat\(buddyMenu\)"[^\n]*buddyMenuProject/)
  assert.match(html, /v-if="isProjectChat\(roomMenu\.chatId\)"[^\n]*roomMenuProject/)
  assert.match(jsSource('ui/pages/list/list.js'), /t\.group\?\.kind === PROJECT_DIM \? t\.group\.project && openProjectHead\(t\.group\.project, at\)/)
})

test('清單頁有註冊專案的選單和框，設定裡改專案先後會記下來', () => {
  const list = jsSource('ui/pages/list/list.js'), menu = jsSource('ui/pages/list/project-menu.mjs')
  assert.ok(list.includes('addProjectParts(app)'))
  assert.ok(menu.includes("app.component('asn-project-menu', AsnProjectMenu)") && menu.includes("app.component('asn-project-dlg', AsnProjectDlg)"))
  assert.ok(list.includes("case 'projectOrder': setProjectOrder(value); break"))
})
