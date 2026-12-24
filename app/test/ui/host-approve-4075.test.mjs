import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as A from '../../ui/lib/account/host-approve.mjs'
import { hasClaimCode, readPeek } from '../../ui/lib/account/cloud-claim.mjs'
const BIND = { kind: 'bind', name: '機房甲', age_s: 125, replaces_key: false }
const HOST = { kind: 'host', name: null, age_s: 30 }
const CLOUD = { kind: 'cloud', name: '小真', age_s: 200 }

const read = f => fs.readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
test('三種碼的預覽與說明句：名字、幾分鐘前、要核對什麼、按下去會怎樣', () => {
  const now = new Date(2026, 11, 14, 8, 30).getTime()
  const line = (b, ...a) => A.describeRequest(A.readPeekBody(b), now, ...a)
  assert.equal(line(BIND), '這組綁定短碼來自你的設備「機房甲」，2 分鐘前（約 08:28）出現。確認那是你剛剛在操作的那台。')
  assert.equal(line({ kind: 'bind', name: '  ', age_s: 0 }), '這組綁定短碼來自你的一台設備，不到 1 分鐘前出現。確認那是你剛剛在操作的那台。')
  assert.equal(line(HOST), '申請加入的是一台無畫面主機，不到 1 分鐘前提出。確認設備碼和主機畫面上顯示的一樣，再按核准。')
  assert.equal(line({ kind: 'host', age_s: -1 }), '申請加入的是一台無畫面主機。確認設備碼和主機畫面上顯示的一樣，再按核准。')
  assert.equal(line(CLOUD), '申請加入的是雲端代理「小真」，3 分鐘前提出。只有在你剛請自己的代理申請、設備碼也和代理在對話裡給你的一樣時，才按核准。')
  assert.equal(A.readPeekBody({ kind: 'bind', name: 'x\u0007y', age_s: 59 }).name, null, '帶控制字元的名字不顯示')
  assert.equal(A.readPeekBody({ kind: 'cloud', name: 'é'.repeat(60), age_s: 3600 }).name, 'é'.repeat(40))
  for (const b of [{ kind: 'x' }, {}, null, { name: 'a' }]) {
    const r = A.readPeekBody(b)
    assert.deepEqual([r.ok, r.code, r.text], [false, 'unknown_kind', '這組碼無法辨認，請重新取得'], JSON.stringify(b))
    assert.equal(A.describeRequest(r, now), '')
  }
  const bind = A.readPeekBody(BIND), host = A.readPeekBody(HOST), cloud = A.readPeekBody(CLOUD)
  assert.equal(A.confirmLine(bind), '按下「確認」後，這台設備會被登記為你本人的設備。不是你剛剛在操作的那台，請不要確認。')
  assert.equal(A.confirmLine(host), '主機是新版時，核准後會一併登記為你本人的設備。')
  assert.equal(A.confirmLine(cloud), '')
  assert.equal(A.replaceWarning(bind), '')
  assert.equal(A.replaceWarning(A.readPeekBody({ ...BIND, replaces_key: true })), '這台之前登記過另一把金鑰，核准後會換成這次的。')
  assert.equal(A.replaceWarning(A.readPeekBody({ ...BIND, replaces_key: 'yes' })), '')
  assert.deepEqual([bind, host, cloud].map(A.approveLabel), ['確認', '', ''])
})

test('綁定短碼不經由連結帶入：深層連結只認邀請碼，核准入口沒有任何從網址或連結取碼的路', () => {
  for (const f of ['app/src-tauri/src/mailroom/invite_link.rs', 'app/src-tauri/src/lib/setup.rs']) assert.ok(!/device_code|user_code/.test(read(f)), f)
  const src = read('app/ui/lib/account/host-approve.mjs')
  assert.ok(!/location|URLSearchParams|searchParams|clipboard/.test(src))
})

test('認領與核准共用同一份字母表與類型清單：不得各抄一份', () => {
  const claim = read('app/ui/lib/account/cloud-claim.mjs'), approve = read('app/ui/lib/account/host-approve.mjs')
  assert.ok(!/\^\[A-HJ-NP-Z2-9\]\{8\}\$/.test(claim), '認領檔不再自抄八碼字母表')
  assert.ok(!/new Set\(\[\s*'cloud'/.test(claim) && !/kind === 'host'/.test(approve), '類型清單只在一處')
  assert.equal(A.ALPHABET_RE.source, '^[A-HJ-NP-Z2-9]{8}$')
  for (const c of ['ABCD2345', 'abcd 2345', 'ABCD0123', 'ABCD234I']) assert.equal(hasClaimCode(c), A.ALPHABET_RE.test(c.replace(/[\s-]+/g, '').toUpperCase()), c)
  for (const k of A.PEEK_KINDS) {
    assert.equal(A.readPeekBody({ kind: k, age_s: 60 }).ok, true, k)
    assert.ok(!readPeek({ kind: k, age_s: 60 }).unknown, k)
  }
  for (const k of ['unknown', 'other', '']) {
    assert.equal(A.readPeekBody({ kind: k }).ok, false, k)
    assert.equal(readPeek({ kind: k }).unknown, true, k)
  }
})

