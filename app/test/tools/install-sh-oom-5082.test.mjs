import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { INSTALL, skip, world } from '../helpers/install-sh-world.mjs'

const TEMPLATE = fileURLToPath(new URL('../../../deploy/linux-bridge/asn-bridge.service', import.meta.url))
const UNIT = 'units/asn-bridge.service'
const DROP = 'units/asn-bridge.service.d/40-asn-oom.conf'
const SAID = /已替 asn-bridge\.service 補上「記憶體用完時只停掉那個程序，不停整個服務」的設定（\S+40-asn-oom\.conf），原本的設定沒有動。要改回原本的設定，刪掉這個檔再執行 sudo systemctl daemon-reload。/
const OLD = /這台的 systemd 版本太舊，不支援「記憶體用完時只停掉那個程序」的設定：記憶體用完時可能整個 asn-bridge 服務一起停掉。要這項保護，請把系統的 systemd 升到 243 以上。/
const lines = text => text.replace(/\r\n/g, '\n').split('\n')

const rewriteUnit = (w, edit) => {
  const file = path.join(w.dir, UNIT)
  fs.writeFileSync(file, edit(fs.readFileSync(file, 'utf8')))
}

test('#5082 範本與 install.sh 新寫的服務都明寫 OOMPolicy=continue 與 KillMode=process，新裝的不另外補 drop-in，也不誤報 systemd 太舊', { skip }, async () => {
  for (const want of ['OOMPolicy=continue', 'KillMode=process']) {
    assert.ok(lines(fs.readFileSync(TEMPLATE, 'utf8')).includes(want), `範本 ${want}`)
    assert.ok(lines(fs.readFileSync(INSTALL, 'utf8')).includes(want), `install.sh ${want}`)
  }
  const w = await world()
  const r = w.run()
  assert.equal(r.status, 0, r.stderr)
  assert.ok(lines(w.read(UNIT)).includes('OOMPolicy=continue'))
  assert.equal(w.read(DROP), '')
  assert.doesNotMatch(r.stdout, SAID)
  assert.doesNotMatch(r.stdout, OLD, '新裝時單元還沒裝好、還沒重新載入就判斷，會把支援的 systemd 誤報成太舊')
})

test('#5082 已裝的服務沒寫 OOMPolicy：重跑只另外補一個 drop-in，原本的單元一個字都不動，再重跑不重複補', { skip }, async () => {
  const w = await world()
  assert.equal(w.run().status, 0)
  rewriteUnit(w, t => t.replace('OOMPolicy=continue\n', '').concat('# 手動改過\n'))
  const before = w.read(UNIT)
  const r = w.run()
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, SAID)
  assert.equal(w.read(DROP), '[Service]\nOOMPolicy=continue\n')
  assert.equal(w.read(UNIT), before)
  const again = w.run()
  assert.equal(again.status, 0, again.stderr)
  assert.doesNotMatch(again.stdout, SAID)
  assert.equal(w.read(DROP), '[Service]\nOOMPolicy=continue\n')
})

test('#5082 更早以前的服務連 KillMode 都沒寫：40 號只補 OOMPolicy，KillMode 由搬位置時寫的 50 號檔補上', { skip }, async () => {
  const w = await world()
  const legacy = fs.readFileSync(TEMPLATE, 'utf8').replace(/\r\n/g, '\n').replace('KillMode=process\n', '').replace('OOMPolicy=continue\n', '#OOMPolicy=continue\n')
  const unit = legacy.replaceAll('<USER>', 'asn').replaceAll('<HOME>', w.home).replaceAll('<NODE_ID>', 'n-old').replace('/usr/local/bin/asn-bridge', `${w.dir}/dest/asn-bridge`)
  fs.writeFileSync(path.join(w.dir, UNIT), unit)
  fs.mkdirSync(path.join(w.home, '.asn'))
  fs.writeFileSync(path.join(w.home, '.asn', 'n-old.key'), 'OLDKEY')
  const r = w.run()
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, SAID)
  assert.equal(w.read(DROP), '[Service]\nOOMPolicy=continue\n')
  assert.equal(w.read(UNIT), unit)
  assert.equal(lines(w.unit()).filter(l => l.startsWith('KillMode=')).at(-1), 'KillMode=process')
})

test('#5082 systemd 太舊不認得 OOMPolicy：講白話說這台沒有這項保護，不寫補了也沒用的 drop-in，安裝照樣做完', { skip }, async () => {
  const fresh = await world()
  const first = fresh.run({ oldSystemd: true })
  assert.equal(first.status, 0, first.stderr)
  assert.match(first.stdout, OLD)
  const w = await world()
  assert.equal(w.run().status, 0)
  rewriteUnit(w, t => t.replace('OOMPolicy=continue\n', ''))
  const r = w.run({ oldSystemd: true })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, OLD)
  assert.doesNotMatch(r.stdout, SAID)
  assert.equal(w.read(DROP), '')
  const now = w.run()
  assert.doesNotMatch(now.stdout, OLD)
  assert.match(now.stdout, SAID)
})

test('#5082 本人自己寫了 OOMPolicy（單元裡或自己的 drop-in 裡、值是什麼都一樣）：照本人的，不補', { skip }, async () => {
  for (const where of ['unit', 'drop']) {
    const w = await world()
    assert.equal(w.run().status, 0)
    if (where === 'unit') rewriteUnit(w, t => t.replace('OOMPolicy=continue\n', 'OOMPolicy = stop\n'))
    else {
      rewriteUnit(w, t => t.replace('OOMPolicy=continue\n', ''))
      fs.writeFileSync(path.join(w.dir, 'units/asn-bridge.service.d/10-mine.conf'), '[Service]\nOOMPolicy=kill\n')
    }
    const r = w.run()
    assert.equal(r.status, 0, r.stderr)
    assert.doesNotMatch(r.stdout, SAID, where)
    assert.equal(w.read(DROP), '', where)
  }
})

test('#5082 補 drop-in 寫不進去：講白話說服務照原本的設定跑，安裝照樣做完', { skip }, async () => {
  const w = await world()
  assert.equal(w.run().status, 0)
  rewriteUnit(w, t => t.replace('OOMPolicy=continue\n', ''))
  const r = w.run({ failing: { install: '40-asn-oom' } })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /寫不進 \S+40-asn-oom\.conf（原因見上一行），asn-bridge\.service 照原本的設定跑：記憶體用完時可能整個服務一起停掉。/)
  assert.doesNotMatch(r.stdout, SAID)
  assert.equal(w.read(DROP), '')
})
