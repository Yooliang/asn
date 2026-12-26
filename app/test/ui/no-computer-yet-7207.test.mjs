import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { nodeKindsOf } from '../../ui/lib/device/device-known.mjs'
import { noComputerYet } from '../../ui/lib/roster/narrow-phone-frame.mjs'
import { capsAndroid } from '../../ui/shells/caps-android.mjs'
import { capsDesktop } from '../../ui/shells/caps-desktop.mjs'
import { capsWeb } from '../../ui/shells/caps-web.mjs'

const of = (members, { caps = capsWeb, rosterLoaded = true } = {}) => noComputerYet({ hosts: caps.hostAgents, rosterLoaded, nodeKinds: nodeKindsOf(members), nodeNames: Object.fromEntries(members.map(m => [m.id, m.name])) })
const WEB = { id: 'w1', name: 'Chrome（Windows）', kind: 'web' }
const PHONE = { id: 'p1', name: '手機', kind: 'phone' }

test('#7207 帳號下還沒有電腦：只有手機、瀏覽器時才算；有電腦、雲端代理、沒回報種類的舊設備都不算', () => {
  assert.equal(of([WEB]), true)
  assert.equal(of([WEB, PHONE], { caps: capsAndroid }), true)
  assert.equal(of([]), true)
  for (const other of [{ id: 'm1', name: '工作機', kind: 'machine' }, { id: 'c1', name: '雲端代理', kind: 'cloud' }, { id: 'old', name: '舊電腦' }]) assert.equal(of([WEB, other]), false, other.name)
})

test('#7207 名單還沒讀到、或這台就是電腦：不說沒有電腦', () => {
  assert.equal(of([WEB], { rosterLoaded: false }), false)
  assert.equal(of([], { caps: capsDesktop }), false)
})

test('#7207 接線：夥伴頁空的時候，沒有電腦就寫怎麼開始，用開新夥伴同一句', () => {
  const src = readFileSync(new URL('../../ui/pages/list/use-tabs-prefs.mjs', import.meta.url), 'utf8')
  assert.match(src, /conn\.value === 'off' \? ROSTER_LOAD_FAIL_TEXT : conn\.value !== 'on' \? ROSTER_CONNECTING_TEXT : onlyLabel\.value \? onlyEmptyText\(onlyLabel\.value\) : noComputerYet\(\{ hosts: caps\.hostAgents, rosterLoaded: rosterReady\.value, nodeKinds: nodeKinds\.value, nodeNames: nodeNames\.value \}\) \? LAUNCH_DEVICES_TEXT\.none : ROSTER_EMPTY_TEXT/)
})
