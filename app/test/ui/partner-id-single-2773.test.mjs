// 夥伴編號（p_ 加 20 個小寫十六進位字元）的格式判斷只有一份：lib/partner-id.mjs 的 isPartnerId（#2773 第 4 項收斂單第 2 張）。
// 以前 avatar.mjs 另外 export 了一份逐字相同的 PARTNER_ID_RE，頭像顯示（avatar.mjs）與頭像同步（core.mjs）各用各的；
// 改規則（例如編號加長）時漏改其中一份，兩邊就對「這是不是夥伴編號」有不同答案。
// 兩條都要紅過才算收斂：①行為——頭像顯示與頭像同步對同一批不合格的編號都略過、合格的都收，跟 isPartnerId 的答案一致；
// ②寫法——app/ui 底下除了 partner-id.mjs 之外，不准再寫這串格式、不准再有人叫 PARTNER_ID_RE。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AsnCore } from '../../ui/lib/core/core.mjs'
import { avatarFor, partnerAvatarKey } from '../../ui/lib/avatar/avatar.mjs'
import { isPartnerId } from '../../ui/lib/partner-id.mjs'
import { walk } from '../helpers/dup-exports-scan.mjs'
import { memStore } from '../helpers.mjs'

const APP = fileURLToPath(new URL('../../', import.meta.url))
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='

// 合格的與各種不合格的（外部資料：後台名單、舊視窗、手打）
const GOOD = ['p_00000000000000000001', 'p_0123456789abcdef0123']
const BAD = [
  'p_0123456789ABCDEF0123',     // 大寫十六進位
  'p_0000000000000000001',      // 19 個字
  'p_000000000000000000001',    // 21 個字
  'p_00000000000000000001\n',   // 尾巴多一個換行
  ' p_00000000000000000001',    // 前面多一個空白
  'q_00000000000000000001',     // 開頭不是 p_
  'p_0000000000000000000g',     // 不是十六進位
  '', 12345, null, undefined,
  ['p_00000000000000000001'],   // 單元素陣列：只用正規式比會被轉成字串當合格
]

test('頭像顯示：夥伴編號合格才採用夥伴自己換的圖，跟 isPartnerId 的答案一致', () => {
  for (const partnerId of [...GOOD, ...BAD]) {
    const avatars = partnerId == null ? {} : { [partnerAvatarKey(partnerId)]: PNG }   // 圖都放好：判斷放錯了就拿得到、測試會紅
    const got = avatarFor({ id: 'W/小文', node: 'W', onRoster: true, partnerId }, { avatars })
    const want = isPartnerId(partnerId) ? { kind: 'upload', src: PNG } : { kind: 'auto', seed: 'W/小文' }
    assert.deepEqual(got, want, `partnerId=${JSON.stringify(partnerId)}`)
  }
  assert.ok(GOOD.every(isPartnerId) && !BAD.some(isPartnerId), '這批合格與不合格的編號，isPartnerId 本身要分得出來')
})

test('頭像同步：名單裡夥伴編號合格才去取圖，跟 isPartnerId 的答案一致', async () => {
  for (const partner_id of [...GOOD, ...BAD]) {
    const asked = []
    const members = [{ id: 'W', offline_agents: [], agents: [{ name: '小文', status: 'idle', cwd_label: 'x', partner_id, avatar_updated_at: 't1' }] }]
    const transport = {
      list: async () => ({ members }),
      inbox: async () => ({ messages: [] }),
      ack: async () => ({}),
      avatar: async () => ({ avatar: PNG }),
      partnerAvatar: async pid => { asked.push(pid); return { avatar: PNG } },
    }
    const core = new AsnCore({ transport, store: memStore(), selfNode: 'T', windowName: 'T-ASN', pollMs: 60_000, rosterMs: 60_000 })
    await core.refreshRoster()
    await core.stop()
    assert.deepEqual(asked, isPartnerId(partner_id) ? [partner_id] : [], `partner_id=${JSON.stringify(partner_id)}`)
  }
})

test('寫法：app/ui 底下只有 partner-id.mjs 寫夥伴編號的格式；沒有人再 export 或用 PARTNER_ID_RE 的第二份', () => {
  const only = 'app/ui/lib/partner-id.mjs'
  const code = text => text.split(/\r?\n/).filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')   // 說明文字裡提到格式不算
  const files = walk(path.join(APP, 'ui'), [])
  assert.ok(files.length > 200, `掃到的檔太少（${files.length}），掃描壞了？`)
  const hits = []
  for (const f of files) {
    const rel = `app/${path.relative(APP, f).split(path.sep).join('/')}`
    if (rel === only) continue
    const t = code(fs.readFileSync(f, 'utf8'))
    if (/p_\[0-9a-f/i.test(t)) hits.push(`${rel}：自己寫了夥伴編號的格式`)
    if (/\bPARTNER_ID_RE\b/.test(t)) hits.push(`${rel}：用了 PARTNER_ID_RE`)
  }
  assert.deepEqual(hits, [], '要判斷是不是夥伴編號，import lib/partner-id.mjs 的 isPartnerId；不要另寫一份')
  const own = code(fs.readFileSync(path.join(APP, '..', only), 'utf8'))
  assert.equal((own.match(/export const PARTNER_ID_RE\b/g) ?? []).length, 1, 'partner-id.mjs 自己那一份還在')
})
