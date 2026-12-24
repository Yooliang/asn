import test from 'node:test'
import assert from 'node:assert/strict'
import { mountComponent } from '../helpers/render.mjs'
import { jsSource } from '../helpers/js-module.mjs'
import { STATE } from '../../ui/lib/device/device-state.mjs'
import { GUIDE_TEXT, GUIDE_VENDORS, guideRows } from '../../ui/lib/device/new-computer-guide.mjs'
import { NewGuideCard } from '../../ui/lib/device/new-computer-guide-view.mjs'
import { remoteGuideRows } from '../../ui/lib/device/remote-guide.mjs'
import { setNodePlatforms } from '../../ui/lib/device/node-platform.mjs'

const states = Object.fromEntries(GUIDE_VENDORS.map(v => [v.key, STATE.NOT_INSTALLED]))
const shown = rows => {
  const m = mountComponent(NewGuideCard, { rows })
  try { return [m.findAll('.ng-link').length, m.container.textContent.split(GUIDE_TEXT.edgeKeep).length - 1] } finally { m.unmount() }
}

test('Linux、Mac 的引導卡不說 Edge 怎麼放行下載；Windows 和還不知道是什麼的照樣說', () => {
  for (const platform of ['linux', 'macos']) assert.deepEqual(shown(guideRows({ states, platform })), [4, 0], platform)
  for (const platform of ['windows', '']) assert.deepEqual(shown(guideRows({ states, platform })), [4, 4], platform)
})

test('手機看別台電腦的引導卡，照那台電腦的系統決定', () => {
  setNodePlatforms({ L: { platform: 'Linux' }, W: { platform: 'windows' } })
  const d = key => ({ key, vendors: [], missing: GUIDE_VENDORS.map(v => ({ key: v.key, state: STATE.NOT_INSTALLED })) })
  assert.equal(shown(remoteGuideRows(d('L'), false))[1], 0)
  assert.equal(shown(remoteGuideRows(d('W'), false))[1], 4)
})

test('接線：電腦版的引導卡帶這台的系統', () => {
  assert.match(jsSource('ui/pages/list/list.js'), /guideRows\(\{ platform: platformOf\(info\.node\),/)
})
