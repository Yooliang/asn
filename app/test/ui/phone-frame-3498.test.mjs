import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { AsnPhoneHead, AsnPhonePlus, AsnPhoneTabs } from '../../ui/parts/phone-frame.mjs'
import { TABS, TAB_LABEL, tabDot, tabLabel } from '../../ui/lib/mobile/mobile.mjs'
import { tabIcon } from '../../ui/lib/chat/line-icons.mjs'

test('手機框分頁列（#3498 第 1 步）：四格順序、字、圖示、紅點、指示條跟寫死範本一樣，點了發 pick', async () => {
  const m = mountComponent(AsnPhoneTabs, {
    tabs: TABS,
    cur: 'me',
    indicator: 2,
    dragging: true,
    labelOf: t => tabLabel(t),
    iconOf: tabIcon,
    dotOf: t => tabDot(t, { chats: 3, notice: 1, update: true }),
  })
  try {
    const nav = m.find('nav.m-tabs')
    assert.ok(nav.classList.contains('dragging'))
    assert.equal(nav.getAttribute('role'), 'tablist')
    assert.equal(nav.getAttribute('aria-label'), '大分頁')
    assert.equal(m.find('.m-ind').style.transform, 'translateX(200%)')
    const btns = m.findAll('button[role="tab"]')
    assert.deepEqual(btns.map(b => b.querySelector('span').textContent), TABS.map(t => TAB_LABEL[t]))
    assert.deepEqual(btns.map(b => b.classList.contains('on')), [false, false, true, false])
    assert.deepEqual(btns.map(b => b.getAttribute('aria-selected')), ['false', 'false', 'true', 'false'])
    assert.deepEqual(btns.map(b => !!b.querySelector('i.red')), [true, false, true, true])
    assert.equal(m.findAll('.m-tab-ic').length, 4)
    await m.trigger(btns[1], 'click')
    assert.deepEqual(m.emitted('pick'), [['chats']])
  } finally { m.unmount() }
})

test('手機框頁頭（#3498 第 1 步）：頭像＋標題＋副行＋右側插槽、返回＋標題＋副字、預設插槽取代標題塊', async () => {
  const m = mountComponent(AsnPhoneHead, { avatar: 'data:,x', avatarClass: 'st-online', title: '阿明' }, {
    slots: {
      sub: () => '副行內容',
      right: () => '右側內容',
    },
  })
  try {
    const head = m.find('header.m-head')
    assert.equal(head.classList.contains('m-chathead'), false)
    assert.deepEqual([...head.children].map(el => el.className), ['m-me', 'm-head-tx'])
    assert.equal(m.find('.m-me').getAttribute('aria-label'), '設定')
    assert.equal(m.find('img.m-pic').className, 'm-pic st-online')
    assert.equal(m.find('.m-title').textContent, '阿明')
    assert.ok(head.textContent.includes('副行內容'))
    assert.ok(head.textContent.includes('右側內容'))
    await m.trigger(m.find('.m-me'), 'click')
    assert.deepEqual(m.emitted('avatar'), [[]])
  } finally { m.unmount() }

  const inner = mountComponent(AsnPhoneHead, { chat: true, back: true, title: '使用指引', sub: '先看這裡' })
  try {
    assert.ok(inner.find('header.m-head.m-chathead'))
    assert.equal(inner.find('button').getAttribute('aria-label'), '返回')
    assert.equal(inner.find('.m-title').textContent, '使用指引')
    assert.equal(inner.find('.m-conn-tx').textContent, '先看這裡')
    await inner.trigger(inner.find('button'), 'click')
    assert.deepEqual(inner.emitted('back'), [[]])
  } finally { inner.unmount() }

  const plain = mountComponent(AsnPhoneHead, { chat: true, back: true, title: '個人' })
  try {
    assert.ok(!plain.find('.m-conn'))
  } finally { plain.unmount() }

  const custom = mountComponent(AsnPhoneHead, { chat: true, back: true, title: '不該出現' }, {
    slots: { default: () => '自訂標題塊' },
  })
  try {
    assert.ok(custom.find('header').textContent.includes('自訂標題塊'))
    assert.ok(!custom.find('.m-head-tx'))
  } finally { custom.unmount() }
})

test('手機框「＋」選單（#3498 第 1 步）：關著只有鈕，開著四項，點外面與選項各發事件', async () => {
  const closed = mountComponent(AsnPhonePlus, { open: false })
  try {
    assert.ok(!closed.find('.m-plus-menu'))
    assert.equal(closed.find('button').getAttribute('aria-expanded'), 'false')
    await closed.trigger(closed.find('button'), 'click')
    assert.deepEqual(closed.emitted('toggle'), [[]])
  } finally { closed.unmount() }

  const open = mountComponent(AsnPhonePlus, { open: true })
  try {
    assert.equal(open.find('button').getAttribute('aria-expanded'), 'true')
    const items = open.findAll('.m-plus-menu button[role="menuitem"]')
    assert.deepEqual(items.map(b => b.textContent), ['建立群組', '加入群組／貼邀請碼', '開新夥伴', '新增專案…'])
    await open.trigger(items[2], 'click')
    assert.deepEqual(open.emitted('pick'), [['launch']])
    await open.trigger(open.find('.m-plus-back'), 'click')
    assert.deepEqual(open.emitted('close'), [[]])
  } finally { open.unmount() }
})
