// #2727：手機開的新視窗，電腦目錄發的編號與後台另發的編號沒對上。
// 做法 A（不改後台）：電腦對剛開、還沒有任何可認鍵的視窗暫不上報（整列不放進夥伴同步），等有鍵、編號穩定那一輪才帶電腦發的編號上報。
// 這裡用 repo 真實的 migration 整鏈（pglite，沒裝就略過；CI 才跑），餵進去的內容和電腦端 Rust 測試
// （app/src-tauri/src/bridge/tests/identity_it/launch_it.rs）斷言的 partner_body 形狀相同：
//   暫不上報那一輪：windows 只有有鍵的視窗與 ASN 自己（都帶電腦發的編號），剛開的視窗不在；
//   有鍵之後：那一列帶 session_id 與電腦發的編號。
// 還原驗證：把暫不上報拿掉（Rust 端改回只拿掉編號仍上報）→ 第一支（整批沒編號的名單後台自己另發）變成現行的真實後果、
// 第二支「沒有為它建列」的前提就不成立；後台答覆的編號與電腦發的不同時第三支變紅。
import test from 'node:test'
import assert from 'node:assert/strict'
import { P, S, boot, count, rows, skip, sync } from './_partner_sync_boot.mjs'

const A = P(0xa1) // 電腦目錄發給剛開視窗的編號（有鍵那一輪才會上報）
const ASN = P(0xa5) // ASN 自己的視窗編號
const FRESH = '新視窗'

test('#2727 暫不上報：整列不在夥伴同步裡，後台沒有為它建列；舊做法（沒編號仍上報）會讓後台自己另發一個', { skip }, async () => {
  const db = await boot()
  // 電腦端新做法：剛開的視窗不在，只有 ASN 自己（有編號）
  const out = await sync(db, [{ name: 'T-ASN', engine: 'asn', partner_id: ASN }])
  assert.deepEqual(out.partners.map(p => p.partner_id), [ASN])
  assert.equal(await count(db), 1)
  assert.deepEqual(await rows(db, `select partner_id from relay.partners where current_name = $1`, [FRESH]), [], '後台沒有為剛開的視窗建列')
  // 對照（舊做法）：同一個視窗只拿掉編號仍上報；整批都沒有編號（例如名單上只有它）時，後台照名字自己另發一個，之後手機拿的就是這個
  const old = await boot()
  const legacy = await sync(old, [{ name: FRESH, engine: 'claude' }])
  const minted = legacy.partners[0]?.partner_id
  assert.match(minted, /^p_[0-9a-f]{20}$/, '舊做法：後台替沒編號的列自己發了編號')
  assert.notEqual(minted, A, '那個編號不是電腦發的')
})

test('#2727 有鍵那一輪帶電腦發的編號：後台就用它建夥伴，手機名單拿到的編號就是電腦目錄的編號，之後每輪同一個', { skip }, async () => {
  const db = await boot()
  await sync(db, [{ name: 'T-ASN', engine: 'asn', partner_id: ASN }]) // 暫不上報的那一輪
  const withKey = [{ name: FRESH, engine: 'claude', session_id: S(7), partner_id: A }, { name: 'T-ASN', engine: 'asn', partner_id: ASN }]
  const first = await sync(db, withKey)
  const codes = out => out.partners.map(p => p.partner_id).sort()
  assert.deepEqual(codes(first), [A, ASN].sort(), '後台採用電腦發的編號')
  for (let i = 0; i < 3; i++) assert.deepEqual(codes(await sync(db, withKey)), [A, ASN].sort(), `第 ${i + 2} 輪還是同一個`)
  assert.deepEqual(await rows(db, `select partner_id from relay.partners where current_name = $1`, [FRESH]), [{ partner_id: A }], '這個名字底下只有電腦發的那一位')
  assert.equal(await count(db), 2, '沒有多出後台另發的列')
})
