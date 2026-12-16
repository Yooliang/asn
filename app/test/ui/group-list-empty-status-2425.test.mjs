import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { AsnStatus } from '../../ui/lib/core/ui-kit.mjs'
import { ROOM_LOAD_FAIL_TEXT } from '../../ui/lib/mobile/mobile-rooms.mjs'
import { mountComponent } from '../helpers/render.mjs'

const html = fs.readFileSync(new URL('../../ui/pages/list/list.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const EMPTY_TEXT = '要和好幾位一起聊，可以建立群組，或貼上別人給你的邀請連結加入。'

test('#2425 群組清單空狀態：電腦版用 AsnStatus 的 empty 掛出原本那句話，不再有 gl-empty-hint', () => {
  const m = mountComponent(AsnStatus, { kind: 'empty', text: EMPTY_TEXT })
  try {
    const p = m.find('p')
    assert.ok(p.classList.contains('asn-status') && p.classList.contains('k-empty'))
    assert.equal(p.getAttribute('role'), 'status')
    assert.equal(p.textContent.trim(), EMPTY_TEXT)
  } finally { m.unmount() }
  assert.ok(html.includes(`<div class="gl-pad" v-if="!roomRows.length && !hub.st.err && !chatQuery.trim()"><asn-status kind="empty" text="${EMPTY_TEXT}"></asn-status></div>`))
  assert.equal(html.includes('gl-empty-hint'), false)
})

test('#2425 群組讀不到的說明：用 AsnStatus 的 fail，讀不到的原句照舊', () => {
  const m = mountComponent(AsnStatus, { kind: 'fail', text: ROOM_LOAD_FAIL_TEXT })
  try {
    const p = m.find('p')
    assert.ok(p.classList.contains('k-fail'))
    assert.equal(p.textContent.trim(), ROOM_LOAD_FAIL_TEXT)
  } finally { m.unmount() }
  assert.equal(html.split(`<asn-status :kind="hub.st.err ? 'fail' : 'empty'"`).length - 1, 2)
})

test('#2425 群組清單裡的狀態列要有 8px 12px 內距（舊的提示有，換成共用元件後不能掉）', () => {
  const css = fs.readFileSync(new URL('../../ui/themes/base/group.css', import.meta.url), 'utf8')
  assert.match(css, /\.gl-pad\{padding:var\(--sp-2\) var\(--sp-3\)\}/)
  assert.equal((html.match(/<div class="gl-pad" v-if=[^>]*><asn-status /g) || []).length, 3)
})
