import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { skip, world } from '../helpers/install-sh-world.mjs'

const DEPLOY = fileURLToPath(new URL('../../../deploy/linux-bridge/', import.meta.url))
const OOMD = /這台開著 systemd-oomd：記憶體吃緊時它會把整個服務群組一起停掉/
const lines = text => text.replace(/\r\n/g, '\n').split('\n')

test('#5087 收件匣與自動回答兩個範本都明寫 OOMPolicy=continue', () => {
  for (const name of ['asn-inbox.service', 'asn-respond.service']) {
    assert.ok(lines(fs.readFileSync(path.join(DEPLOY, name), 'utf8')).includes('OOMPolicy=continue'), name)
  }
})

test('#5087 這台開著 systemd-oomd：安裝與搬位置都講白話，沒開就不講', { skip }, async () => {
  const on = await world()
  const a = on.run({ activeOther: 'systemd-oomd' })
  assert.equal(a.status, 0, a.stderr)
  assert.match(a.stdout, OOMD)
  const b = on.run({ activeOther: 'systemd-oomd' })
  assert.equal(b.status, 0, b.stderr)
  assert.match(b.stdout, OOMD)
  assert.doesNotMatch(on.run().stdout, OOMD)
  const off = await world()
  assert.doesNotMatch(off.run().stdout, OOMD)
})
