import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { compareVersions } from '../../../release/auto_publish_core.mjs'
import { INSTALL, skip, world, sameAsSite } from '../helpers/install-sh-world.mjs'

const fakeBridge = said => `#!/bin/sh\necho "bridge $1 $(cat | wc -c | tr -d ' ')" >> "$ASN_TEST_DIR/calls"\n[ "$1" != --version ] || echo "${said}"\n`

test('#4298 install.sh：服務在用的那一份比下載站新（例如手機更新到 9.8.10、下載站還是 9.8.7）時，重跑不換檔、不重新啟動，講白話告訴使用者', { skip }, async () => {
  const w = await world()
  assert.equal(w.run().status, 0)
  const newer = fakeBridge('asn-bridge 9.8.10')
  fs.writeFileSync(path.join(w.lib, 'asn-bridge'), newer, { mode: 0o755 })
  fs.writeFileSync(path.join(w.lib, 'asn-cli'), '手機更新過的 asn-cli')
  const r = w.run()
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.calls, /^bridge --version 0$/m)
  assert.equal(w.read(`${w.libRel}/asn-bridge`), newer)
  assert.equal(w.read(`${w.libRel}/asn-cli`), '手機更新過的 asn-cli')
  assert.doesNotMatch(r.calls, /systemctl restart|move-install/)
  assert.match(r.stdout, /服務在用的 asn-bridge 是 9\.8\.10，比下載站的 9\.8\.7 新（可能已經從手機更新過）：保留原本的，不換成下載站的版本，服務也不重新啟動。/)
  assert.doesNotMatch(r.stdout, /已安裝 asn-bridge/)
})

test('#4298 install.sh：服務在用的那一份比下載站舊或讀不出版本時，照樣換成下載站的版本並重新啟動', { skip }, async () => {
  for (const said of ['asn-bridge 9.8.6', 'asn-bridge 9.7.30', '', 'asn-bridge 9..8']) {
    const w = await world()
    assert.equal(w.run().status, 0)
    fs.writeFileSync(path.join(w.lib, 'asn-bridge'), fakeBridge(said), { mode: 0o755 })
    const r = w.run()
    assert.equal(r.status, 0, r.stderr)
    for (const name of ['asn-bridge', 'asn-cli']) assert.ok(sameAsSite(w, name), `${said} ${name}`)
    assert.match(r.calls, /sudo systemctl restart asn-bridge\.service/, said)
    assert.match(r.stdout, /已安裝 asn-bridge 與 asn-cli 9\.8\.7/, said)
    if (!/^asn-bridge 9\.\d+\.\d+$/.test(said)) assert.match(r.stdout, /讀不出 .*asn-bridge 現在的版本，照下載站的 9\.8\.7 換掉/, said)
  }
})

test('#4298 install.sh 比版號照數字比，跟發版腳本的 compareVersions 結果一致', { skip }, () => {
  const text = fs.readFileSync(INSTALL, 'utf8')
  const lib = text.slice(0, text.lastIndexOf('\nmain'))
  const pairs = [['0.3.30', '0.3.9'], ['0.3.9', '0.3.30'], ['0.3.10', '0.3.10'], ['1.0.0', '0.99.99'], ['0.4.0', '0.3.99'], ['0.3.9', '0.3.10'], ['10.0.0', '9.0.0']]
  for (const [a, b] of pairs) {
    const r = spawnSync('sh', ['-c', `${lib}\nnewer_version "$1" "$2"`, 'sh', a, b], { encoding: 'utf8' })
    assert.equal(r.status === 0, compareVersions(a, b) > 0, `${a} 對 ${b}`)
  }
})
