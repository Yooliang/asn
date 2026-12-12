import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const read = p => fs.readFileSync(new URL(p, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

test('1763-9 手機確認指紋三個浮層只在共用元件 AsnPeerVerify，m.html 只接線', () => {
  const html = read('../../ui/pages/m/m.html')
  const css = read('../../ui/themes/base/mobile.css')
  const parts = read('../../ui/parts/known-peers.mjs')
  assert.match(parts, /export const AsnPeerVerify = \{/)
  for (const v of ['vp.method && vp.cur', 'vp.sheet && vp.cur && vp.ch', "fs.phase === 'wait'"]) {
    assert.ok(parts.includes(v), `共用元件少了 ${v}`)
    assert.ok(!html.includes(v), `m.html 還留著 ${v}`)
  }
  assert.doesNotMatch(html, /m-fps/)
  assert.doesNotMatch(css, /m-fps/)
  assert.match(read('../../ui/parts/known-peers.css'), /\.m-fps-spin\{/)
  assert.match(html, /<link rel="stylesheet" href="\.\.\/\.\.\/parts\/known-peers\.css">/)
  const tag = html.slice(html.indexOf('<asn-peer-verify'), html.indexOf('</asn-peer-verify>'))
  assert.ok(tag.length > 0, 'm.html 要用 asn-peer-verify')
  const wires = [':vp="vp"', ':fs="fs"', ':title="peerSheetTitle"', ':body="peerSheetBody"', ':texts="KNOWN_TEXT"', ':show-texts="FP_SHOW_TEXT"', '@method-close="closeMethodSheet"', '@fp-start="fpShowStart"', '@pick-instead="methodPickInstead"', '@fp-end="fpShowEnd"', '@fp-scan="fpShowScan"', '@fp-retry="fpShowRetry"', '@choose="choosePeer"', '@sheet-close="closePeerSheet"']
  for (const w of wires) assert.ok(tag.includes(w), `m.html 接線少了 ${w}`)
  const emits = [...parts.slice(parts.indexOf('export const AsnPeerVerify')).matchAll(/\$emit\('([a-z-]+)'/g)].map(m => m[1])
  for (const e of new Set(emits)) assert.ok(wires.some(w => w.startsWith(`@${e}=`)), `元件送出 ${e}，m.html 沒接`)
  assert.match(read('../../ui/pages/m/m.js'), /app\.component\('AsnPeerVerify', AsnPeerVerify\)/)
})
