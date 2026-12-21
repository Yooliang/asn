import { test } from 'node:test'
import assert from 'node:assert/strict'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'
import { PLAY_BUTTON_LABEL } from '../../ui/lib/update/play-update.mjs'
import { narrowPanelProps, widePhonePanelProps } from '../../ui/lib/roster/narrow-settings.mjs'
import { jsSource } from '../helpers/js-module.mjs'

const STATUS = { tone: '', head: '', lines: [] }
const st = () => ({ autoCheck: true, upd: { checking: false, installing: false, status: STATUS }, log: [], logNote: '', logRetry: false, play: { kind: 'new', version: '0.3.5' } })

async function mountUpdate(extra) {
  const { mountComponent } = await import('../helpers/render.mjs')
  const { SettingsPanel } = await import('../../ui/lib/settings/settings-panel.mjs')
  const m = mountComponent(SettingsPanel, { st: st(), catKey: 'update', ...extra })
  try {
    return {
      play: m.findAll('button').some(b => b.textContent.trim() === PLAY_BUTTON_LABEL),
      check: m.container.textContent.includes('立即檢查'),
      reload: m.container.textContent.includes('重新整理頁面就是最新版'),
    }
  } finally { m.unmount() }
}

test('#5007 設定更新清單看 caps.storeUpdate，不看 phone', async () => {
  assert.deepEqual(await mountUpdate({ phone: true, caps: capsAndroid, layout: 'stack' }), { play: true, check: false, reload: false })
  assert.deepEqual(await mountUpdate({ phone: false, caps: capsDesktop }), { play: false, check: true, reload: false })
  assert.deepEqual(await mountUpdate({ phone: true, caps: capsDesktop }), { play: false, check: true, reload: false }, 'phone 是手機但能力表不走商店，就不給 Play 項')
  assert.deepEqual(await mountUpdate({ phone: false, caps: capsAndroid, layout: 'stack' }), { play: true, check: false, reload: false }, 'phone 不是手機但能力表走商店，就給 Play 項')
  assert.deepEqual(await mountUpdate({ phone: true, caps: capsWeb }), { play: false, check: false, reload: true }, '網頁版兩種更新都沒有，不畫沒作用的項，只寫重新整理就是最新版')
  assert.deepEqual(await mountUpdate({ phone: false, caps: capsWeb, layout: 'stack' }), { play: false, check: false, reload: true }, '#4401 真的掛設定面板：網頁兩種版面都寫那一句（setup 漏回傳 updateReload 會紅）')
})

test('#5007 三個真實掛載都把真能力表傳進設定面板', () => {
  assert.equal(narrowPanelProps({ kind: 'setting', cat: 'update' }, { phone: true, caps: capsAndroid }).caps, capsAndroid)
  assert.equal(widePhonePanelProps({ phone: true, peerVerify: null, caps: capsAndroid }).caps, capsAndroid)
  assert.equal(widePhonePanelProps({ phone: false, peerVerify: null, caps: capsDesktop }).caps, capsDesktop)
  const list = jsSource('ui/pages/list/list.js')
  assert.match(list, /phone: isPhone, caps, settle:/, '清單頁窄版要把 caps 傳進 useNarrowSettings')
  assert.match(list, /widePanel: widePhonePanelProps\(\{ phone: isPhone, peerVerify, caps \}\)/, '清單頁寬版要把 caps 傳進 widePanel')
  assert.match(jsSource('ui/lib/roster/narrow-settings-view.mjs'), /const ctx = \(\) => \(\{ acctTab: setSt\.acctTab, phone, caps \}\)/)
  assert.match(jsSource('ui/pages/panel/panel.html'), /<settings-panel :caps="caps"/, '獨立設定視窗要傳 caps')
  assert.match(jsSource('ui/pages/panel/panel.js'), /st, meAv, caps, ctl,/, '獨立設定視窗要把 capsDesktop 交給模板')
  assert.match(jsSource('ui/lib/settings/settings-panel.mjs'), /updateList = caps\.storeUpdate \? PLAY_ITEMS : updateItems\(caps\)/)
})
