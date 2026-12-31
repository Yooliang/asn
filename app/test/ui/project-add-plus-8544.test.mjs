import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Vue, listHtml, settle, win } from '../helpers/list-page-rig.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { assertNoEl, mountComponent } from '../helpers/render.mjs'
import { AsnPhonePlus } from '../../ui/parts/phone-frame.mjs'
import { narrowPlusPick } from '../../ui/lib/roster/narrow-phone-frame.mjs'

const menu = await import('../../ui/pages/list/project-menu.mjs')
const { projects } = await import('../../ui/pages/list/startup-prefs.mjs')
const open = Vue.ref(true)
const app = Vue.createApp({
  setup: () => ({ ...menu, launchPicker: open, launchPickerPos: { x: 0, y: 0 }, launchPickerEl: null, termWaitCount: 0, closeLaunchPicker: () => { open.value = false } }),
  template: [/<ul class="av-menu launch-picker"[\s\S]*?<\/ul>/, /<asn-project-dlg [^\n]*<\/asn-project-dlg>/].map(part => listHtml.match(part)[0]).join(''),
})
menu.addProjectParts(app)
app.mount(win.document.body.appendChild(win.document.createElement('div')))

const buttons = () => [...win.document.querySelectorAll('button')]
const click = async text => { buttons().find(b => b.textContent.trim() === text).click(); await settle() }
const box = () => win.document.querySelector('[role="dialog"]')
const type = async name => { const input = box().querySelector('input'); input.value = name; input.dispatchEvent(new win.Event('input')); await settle() }

test('#8544 「＋」選單新增專案：共用樣式的輸入框；建好後在框裡說明怎麼放對話進去', async () => {
  assert.deepEqual([...win.document.querySelectorAll('.launch-picker .menu-head')].map(li => li.textContent), ['群組'])
  await click('新增專案…')
  assert.equal(open.value, false)
  assert.equal(box().querySelector('input').className, 'set-input')
  await type('官網')
  await click('新增')
  assert.deepEqual(projects.value.projects.map(p => p.name), ['官網'])
  assert.deepEqual(projects.value.members, [])
  assert.match(box().textContent, /已新增「官網」。裡面還沒有對話，名單上先不會顯示。/)
  assertNoEl(box(), 'input')
  assert.deepEqual([...box().querySelectorAll('.partner-actions button')].map(b => b.textContent.trim()), ['知道了'])
  assert.equal(win.document.activeElement.textContent.trim(), '知道了')
  await click('知道了')
  assertNoEl(win.document.body, '[role="dialog"]')
})

test('#8544 「＋」新增同名專案：留在框裡說原因，不會多建', async () => {
  open.value = true
  await settle()
  await click('新增專案…')
  await type('官網')
  await click('新增')
  assert.ok(box().querySelector('input'))
  assert.match(box().textContent, /已經有同名的專案/)
  assert.equal(projects.value.projects.length, 1)
  await click('取消')
  assertNoEl(win.document.body, '[role="dialog"]')
})

test('#8544 名字欄按 Enter 會擋掉預設動作，說明頁不被同一下按掉；連按兩下的第二下也不關', async () => {
  open.value = true
  await settle()
  await click('新增專案…')
  const enter = isComposing => {
    const e = new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    Object.defineProperty(e, 'isComposing', { value: isComposing })
    box().querySelector('input').dispatchEvent(e)
    return e
  }
  await type('網站')
  assert.equal(enter(true).defaultPrevented, false)
  await settle()
  assert.ok(box().querySelector('input'))
  assert.equal(enter(false).defaultPrevented, true)
  await settle()
  assert.match(box().textContent, /已新增「網站」/)
  const ok = () => buttons().find(b => b.textContent.trim() === '知道了')
  ok().dispatchEvent(new win.MouseEvent('click', { bubbles: true, detail: 2 }))
  await settle()
  assert.match(box().textContent, /已新增「網站」/)
  await click('知道了')
  assertNoEl(win.document.body, '[role="dialog"]')
})

test('#8544 手機與窄版的「＋」也有新增專案…，點了開同一個框', async () => {
  const picked = []
  const phone = mountComponent(AsnPhonePlus, { open: true })
  try {
    const item = phone.findAll('.m-plus-menu button[role="menuitem"]').find(b => b.textContent === '新增專案…')
    await phone.trigger(item, 'click')
    picked.push(...phone.emitted('pick'))
  } finally { phone.unmount() }
  assert.deepEqual(picked, [['project']])
  assert.equal(narrowPlusPick('project'), 'project')
  assert.match(jsSource('ui/pages/list/list.js'), /else if \(pick === 'project'\) openProjectAdd\(\)/)
})

test('#8544 清單頁把「＋」選單要用的字和動作交給畫面', () => {
  assert.match(jsSource('ui/pages/list/list.js'), /PROJECT_MOVE_LABEL, PROJECT_NEW_LABEL, openProjectAdd, isProjectChat/)
})
