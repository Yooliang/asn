import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mountComponent, assertNoEl } from '../helpers/render.mjs'

const panel = async bridge => {
  const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')
  const st = { closeTo: 'tray', trayOk: true, autostart: { supported: true, on: false, busy: false, blocked: '', note: '' }, guard: { supported: true, on: false, busy: false, paused: '', blocked: '' }, bridge: { enabled: true, running: true, unaddressedTo: '小杰', unaddressedMissing: false, error: '', busy: false, confirm: false, ...bridge } }
  return mountComponent(SettingsPanel, { catKey: 'window', st })
}

test('沒指定收件人的信：填的名字現在沒有夥伴在叫，就在欄位下面說信會去哪', async () => {
  const m = await panel({ unaddressedMissing: true })
  try { assert.equal(m.find('[data-unaddressed-note]').textContent.trim(), '現在沒有叫「小杰」的夥伴開著，信會先交給你本人。') } finally { m.unmount() }
})

test('沒指定收件人的信：對得到夥伴就不多說、也不留空行', async () => {
  const m = await panel()
  try { assertNoEl(m, '[data-unaddressed-note]') } finally { m.unmount() }
})

test('有沒有這位夥伴照收發室說的，不拿畫面上的名單自己猜', () => {
  const src = readFileSync(new URL('../../ui/pages/list/startup-prefs.mjs', import.meta.url), 'utf8')
  assert.match(src, /unaddressedMissing: s\.unaddressed_missing === true/)
})
