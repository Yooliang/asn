import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as W from '../../../site_official/public/link/logic.mjs'
import * as A from '../../ui/lib/account/host-approve.mjs'
import { hasClaimCode, readPeek } from '../../ui/lib/account/cloud-claim.mjs'
const BIND = { kind: 'bind', name: '機房甲', age_s: 125, replaces_key: false }
const HOST = { kind: 'host', name: null, age_s: 30 }
const CLOUD = { kind: 'cloud', name: '小真', age_s: 200 }

const read = f => fs.readFileSync(new URL(`../../../${f}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
test('與官網核准頁同文：文字常數、判斷與說明句逐筆相同（改一邊要改另一邊）', () => {
  for (const k of ['review', 'confirm', 'replaces', 'button']) assert.equal(A.BIND_TEXT[k], W.BIND_TEXT[k], k)
  assert.equal(A.hostConfirmText(), W.confirmText({ ok: true, cloud: false }))
  assert.equal(A.UNKNOWN_KIND_TEXT, W.errorText('unknown_kind'))
  const bodies = [BIND, { ...BIND, replaces_key: true }, HOST, CLOUD, { kind: 'bind', name: '  ', age_s: 0 }, { kind: 'bind', name: 'x\u0007y', age_s: 59 }, { kind: 'host', age_s: -1 }, { kind: 'cloud', name: 'é'.repeat(60), age_s: 3600 }, { kind: 'x' }, {}, null, { name: 'a' }]
  const now = Date.parse('2026-12-14T08:30:00')
  for (const b of bodies) {
    const mine = A.readPeekBody(b), theirs = W.readPeekReply(200, b)
    assert.deepEqual(mine, theirs, JSON.stringify(b))
    assert.equal(A.describeRequest(mine, now), W.describeRequest(theirs, now), JSON.stringify(b))
    assert.equal(A.confirmLine(mine), W.confirmText(theirs))
    assert.equal(A.replaceWarning(mine), W.replaceWarning(theirs))
    assert.equal(A.approveLabel(mine) || '核准', W.approveLabel(theirs))
  }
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

