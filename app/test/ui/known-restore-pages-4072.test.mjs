import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { TEXT as KNOWN } from '../../ui/lib/device/known-peers.mjs'
import { TEXT as PHONE } from '../../ui/lib/mobile/mobile-known-peers.mjs'
import { AsnPeerForgotten } from '../../ui/parts/peer-forgotten.mjs'
import { mountComponent } from '../helpers/render.mjs'

const read = path => fs.readFileSync(new URL(`../../ui/${path}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('#4072 手機忘記說明：自動認得的要按重新記住，其他的才當第一次', () => {
  assert.ok(PHONE.forgetNote.includes(`自動認得的設備不會自動認回（要到它的設備詳情按「${KNOWN.restore}」）`), PHONE.forgetNote)
  assert.ok(PHONE.forgetNote.includes('其他的下次連上去會當成第一次'), PHONE.forgetNote)
})

const CARDS = [
  { where: '電腦', file: 'lib/settings/settings-panel.mjs', layout: 'split', button: '.dv-restore-peer', state: seen => ({ peerBlockedLayout: 'split', KNOWN, st: { known: { busy: false } }, curDev: { key: 'old' }, act: (...a) => seen.push(a) }), sent: [['known-restore', 'old']] },
]

for (const card of CARDS) {
  test(`#4072 ${card.where}設備詳情：忘記過的那台出「重新記住」卡，按下去送出這一台`, async () => {
    const tag = read(card.file).match(/<asn-peer-forgotten [^>]*><\/asn-peer-forgotten>/)?.[0]
    assert.ok(tag, `${card.file} 要放重新記住卡`)
    for (const shown of [true, false]) {
      const seen = []
      const host = { components: { AsnPeerForgotten }, setup: () => ({ ...card.state(seen), curForgotten: shown }), template: `<div>${tag}</div>` }
      const m = mountComponent(host, {})
      try {
        const button = m.find(card.button)
        assert.equal(Boolean(button), shown)
        if (!shown) continue
        assert.equal(button.textContent.trim(), KNOWN.restore)
        await m.trigger(button, 'click')
        assert.deepEqual(seen, card.sent)
      } finally { m.unmount() }
    }
  })
}
