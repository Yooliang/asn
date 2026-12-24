import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src-tauri/src/util/key_tables.rs')
const src = fs.readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n')

const REGISTERED = {
  MailIdSet: '信件編號',
  MailIdMap: '信件編號',
  MailIdTable: '信件編號',
  AlertKeySet: '告警類別代號',
  AlertKeyMap: '告警類別代號',
  RequestIdSet: '請求編號',
  HttpHeaders: '標頭名稱',
  RequestIdTable: '請求編號',
  PartnerIdSet: '夥伴編號',
  SessionIdTable: '對話編號',
  TermIdMap: '終端編號',
  TermIdTable: '終端編號',
  TermIdKeys: '終端編號',
  TermIdSet: '終端編號',
  StepIdSet: '步驟編號',
  ThreadIdSet: '對話串編號',
  ThreadIdTable: '對話串編號',
  QueryParams: '查詢參數名稱',
  SourcePathMap: '來源檔路徑',
  GrantCategorySet: '授權類別',
  EnvNames: '環境變數名稱',
  PathKeySet: '路徑',
  MuxSocketMap: '終端服務的連線路徑',
  DistroTable: '子系統發行版名稱',
  ProfileTable: '設定檔代號',
  RoomIdTable: '對話編號（群組與兩人對話）',
  SeatIdTable: '成員編號',
}

const declared = () => [...src.matchAll(/^pub type (\w+)(?:<[^>]*>)?\s*=\s*(?:HashMap|BTreeMap|HashSet|BTreeSet)<String/gm)].map(m => m[1]).sort()
const NAMEISH = /夥伴名|夥伴的名字|視窗名|window_?name|agent_?name|nick|display_?name/i

test('#2771 key_tables.rs 的字串鍵別名：新增別名要先登記鍵是什麼，沒登記就紅', () => {
  const now = declared()
  assert.ok(now.length >= 20, '掃得到夠多別名：' + now.length)
  const fresh = now.filter(n => !Object.hasOwn(REGISTERED, n))
  assert.deepEqual(fresh, [], '這些別名還沒在這支測試的 REGISTERED 登記（鍵是什麼）：\n' + fresh.join('\n') + '\n登記時要寫明鍵是什麼，而且不能是夥伴名字（認人一律拿夥伴編號）。')
  const gone = Object.keys(REGISTERED).filter(n => !now.includes(n))
  assert.deepEqual(gone, [], '這些登記的別名已經不存在，從 REGISTERED 拿掉：\n' + gone.join('\n'))
})

test('#2771 登記的鍵說明不能是夥伴名字；檔頭仍寫明鍵不是夥伴名', () => {
  for (const [alias, key] of Object.entries(REGISTERED)) {
    assert.ok(key.length > 0, alias)
    assert.doesNotMatch(key, NAMEISH, `${alias}：鍵不能是夥伴名字`)
  }
  assert.match(src.split('\n').slice(0, 4).join('\n'), /不是夥伴名/)
})

test('#2771 還原驗證：多一個沒登記的別名、或把鍵登記成夥伴名字，都會被抓到', () => {
  const extra = src + '\npub type PartnerNameMap<V> = HashMap<String, V>;\n'
  const found = [...extra.matchAll(/^pub type (\w+)(?:<[^>]*>)?\s*=\s*(?:HashMap|BTreeMap|HashSet|BTreeSet)<String/gm)].map(m => m[1])
  assert.ok(found.includes('PartnerNameMap') && !Object.hasOwn(REGISTERED, 'PartnerNameMap'))
  assert.match('夥伴名字', NAMEISH)
  assert.match('window_name', NAMEISH)
})
