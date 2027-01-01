import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULT_IMPLS, TRANSPORT_METHODS } from '../../ui/shells/transports.mjs'
import { MAX_OPEN, VIEW_SECS } from '../../ui/lib/web/web-view-session.mjs'
import { WEB_GROUP_ACTIONS } from '../../ui/lib/web/web-requests.mjs'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const doc = () => fs.readFileSync(path.join(root, 'docs/網頁版使用說明.md'), 'utf8')
const levels = () => {
  const src = fs.readFileSync(path.join(root, 'supabase/functions/_shared/web_session.ts'), 'utf8')
  const pick = key => [...(src.match(new RegExp(`\\n  ${key}: \\[([^\\]]*)\\]`))?.[1] ?? '').matchAll(/"([a-z_]+)"/g)].map(m => m[1])
  return { A: pick('A'), D: pick('D'), 待定: pick('待定') }
}
const section = (start, end) => doc().split(start)[1]?.split(end)[0] ?? ''
const cannot = () => section('下面這幾類網頁不能做', '下面這幾類網頁還在做')
const pending = () => section('下面這幾類網頁還在做', '##')
const webUnsupported = async group => {
  const impl = DEFAULT_IMPLS.web[group]
  const name = TRANSPORT_METHODS[group].find(n => n !== 'supported')
  return impl[name]().then(() => false, () => true)
}

test('#4410 網頁版使用說明：沒開網頁時收到的信，下次打開從歷史補回', () => {
  assert.match(doc(), /下次打開網頁時[^。]*歷史補回/)
  assert.match(doc(), /不是即時收到/)
})

test('#4410 網頁版使用說明：網頁沒有推播，瀏覽器通知只在分頁開著時才有', () => {
  assert.match(doc(), /網頁沒有推播/)
  assert.match(doc(), /瀏覽器通知只在分頁開著時才有/)
})

test('#4397 網頁版使用說明：丁版不用先在手機上允許', () => {
  const s = doc()
  assert.match(s, /不用先在手機上[^。]*允許/)
  for (const k of ['每次都要手機允許', '同一次登入問一次', '沒有 Android 手機']) assert.ok(!s.includes(k), `丁版已經沒有手機允許，不該再寫「${k}」`)
})

test('#4397 網頁版使用說明：閒置登出的選項與預設、總時長 14 天、設備頁可以登出網頁', () => {
  const s = doc()
  assert.match(s, /1 小時、4 小時、12 小時、1 天、3 天或 7 天，預設 4 小時/)
  assert.match(s, /網頁上不能改這個設定/)
  assert.match(s, /登入滿 14 天一定會登出/)
  assert.match(s, /設備頁看得到[^。]*網頁登入[^。]*全部登出/)
})

test('#5721 網頁版使用說明：網頁不能做的不只 8 碼核准，每一類都對得上後台禁止的級別', () => {
  assert.ok(!/只有 8 碼核准[^。]*網頁不能做/.test(doc()), '網頁不能做的不只 8 碼核准，不該寫「只有」')
  const lv = levels()
  const rows = [
    { says: /8 碼核准/, action: 'device_code_approve', level: 'D' },
    { says: /新增雲端代理/, action: 'cloud_node_create', level: 'D' },
    { says: /改設備、視窗的名字/, action: 'device_rename', level: '待定' },
    { says: /改設備、視窗的名字/, action: 'window_rename', level: '待定' },
    { says: /改頭像/, action: 'set_avatar', level: '待定' },
    { says: /回覆 AI 要權限的請求/, action: 'perm_req_decide', level: 'D' },
    { says: /改通知設定/, action: 'account_notice_prefs', level: 'D' },
  ]
  const list = cannot()
  for (const r of rows) {
    assert.match(list, r.says, `網頁不能做的清單要寫到 ${r.says}`)
    assert.ok(lv[r.level].includes(r.action), `${r.action} 不在後台 ${r.level} 級，說明寫網頁不能做就對不上`)
  }
  assert.ok(!/群組/.test(list), '群組改名網頁可以做，不能做的清單不該寫到群組')
  assert.match(list, /帳號的名字網頁可以改/)
  assert.ok(lv.A.includes('account_name'), '說明寫帳號名字網頁可以改，後台 account_name 要在 A 級')
  assert.ok(!/改設備、帳號/.test(list))
  assert.ok(WEB_GROUP_ACTIONS.includes('group_rename'))
})

test('#5721 網頁版使用說明：網頁還在做的每一類，網頁殼現在真的不支援', async () => {
  const list = pending()
  const rows = [
    { says: /登入 AI 的帳號/, group: 'accountAuth' },
  ]
  for (const r of rows) {
    assert.match(list, r.says, `網頁還在做的清單要寫到 ${r.says}`)
    assert.ok(await webUnsupported(r.group), `網頁殼的 ${r.group} 已經能用，說明要把它從還在做的清單拿掉`)
  }
  for (const a of ['group_invite_create', 'group_ai_add']) assert.ok(WEB_GROUP_ACTIONS.includes(a), `網頁不能做 ${a} 了，說明要把群組邀請與帶 AI 寫回還在做的清單`)
  assert.ok(!/群組/.test(list), '網頁已經能邀請別人加入群組、把 AI 加進群組，還在做的清單不該寫到群組')
})

test('#4406 網頁版使用說明：看別台畫面、在裡面打字網頁都能做，不用代碼也不用允許', () => {
  assert.equal(DEFAULT_IMPLS.web.remoteView, DEFAULT_IMPLS.desktop.remoteView, '網頁殼看畫面走跟電腦同一組指令')
  assert.equal(DEFAULT_IMPLS.web.remoteInput, DEFAULT_IMPLS.desktop.remoteInput, '網頁殼打字走跟電腦同一組指令')
  assert.ok(!/看畫面|打字/.test(pending()), '網頁已經能看別台的畫面、在裡面打字，還在做的清單要拿掉')
  assert.match(doc(), /看著畫面時就能打字：[^。]*按「送出」/)
  assert.match(doc(), /一樣不用代碼，也不用先允許/)
  assert.match(doc(), /看別台電腦上的畫面也能在網頁上做：[^。]*按「終端」就看得到，不用代碼，也不用先在手機上允許/)
  assert.match(doc(), new RegExp(`最多同時看 ${MAX_OPEN} 個，一次最多看 ${VIEW_SECS / 60} 分鐘`))
})

test('#6862 網頁版使用說明：網頁能替別台電腦開新夥伴，還在做的清單不再寫開新視窗', () => {
  assert.equal(DEFAULT_IMPLS.web.launch, DEFAULT_IMPLS.phone.launch, '網頁殼開新夥伴走手機那一套')
  assert.ok(!/開新的 AI 視窗/.test(pending()), '網頁已經能開新夥伴，還在做的清單要拿掉')
  assert.match(doc(), /替你的其他電腦開新的 AI 視窗也能在網頁上做/)
  assert.match(doc(), /只能開在別台電腦上/)
})

test('#6863 網頁版使用說明：關閉、封存、換模型網頁能做，改視窗名字仍寫不能做', () => {
  assert.equal(DEFAULT_IMPLS.web.partnerOps, DEFAULT_IMPLS.phone.partnerOps, '網頁殼管理夥伴走手機那一套')
  assert.equal(DEFAULT_IMPLS.web.models, DEFAULT_IMPLS.phone.models)
  assert.ok(!/關掉或封存|換模型/.test(pending()), '網頁已經能關閉、封存、換模型，還在做的清單要拿掉')
  assert.match(doc(), /管理別台電腦上的 AI 視窗也能在網頁上做：[^。]*換模型、關閉[^。]*封存/)
  assert.match(cannot(), /改設備、視窗的名字/)
  assert.match(doc(), /只有改視窗的名字網頁還不能做/)
})

test('#6864 網頁版使用說明：切換別台帳號網頁能做，登入 AI 帳號還在做，總清單仍看不到', () => {
  assert.ok(!/切換/.test(pending()), '網頁已經能切換別台的帳號，還在做的清單不該再寫切換')
  assert.match(pending(), /登入 AI 的帳號/)
  assert.match(doc(), /切換別台電腦的 AI 帳號也能在網頁上做：在設備詳情選一台電腦[^。]*切換/)
  assert.match(doc(), /整個帳號的總清單與額度網頁還看不到/)
})

test('#1751 0.4 總表：工作項寫現行標題，不再寫主控動作要經手機允許', () => {
  const s = fs.readFileSync(path.join(root, 'docs/0.4-總表.md'), 'utf8')
  assert.match(s, /\| #1751 \| 網頁版：瀏覽器登入收發信，主控動作網頁登入就能做 \|/)
  assert.ok(!s.includes('主控動作要經手機允許'), '擁有者已定網頁登入就能做，總表不該再寫要經手機允許')
})
