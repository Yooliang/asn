import { test } from 'node:test'
import assert from 'node:assert/strict'
import { modernClaudePage, opProgressView } from '../../ui/lib/partner/partner-ops.mjs'
import { runTakeover } from '../../ui/lib/partner/takeover.mjs'
import { srcModule } from '../helpers/rs-module.mjs'

const OLD_PROFILE = '這台電腦的啟動設定裡沒有可用的 Claude，原本的視窗沒有關閉。請到這台的 設定 → 啟動設定 加上 Claude 再按一次'
const NEW_PROFILE = '這台電腦還沒有可用的 Claude，原本的視窗沒有關閉。請到這台的 設定 → 進階設定 → Claude 確認安裝與登入狀態，再按一次'
const OLD_PROGRAM = '找不到啟動 Claude 要用的程式，重開一定會失敗，原本的視窗沒有關閉。請到這台的 設定 → 啟動設定 確認 Claude 的位置'
const NEW_PROGRAM = '找不到啟動 Claude 要用的程式，重開一定會失敗，原本的視窗沒有關閉。請到這台的 設定 → 進階設定 → Claude 確認安裝狀態'

test('#6285 電腦端兩句改指「設定 → 進階設定 → Claude」，不再指向啟動設定', () => {
  const takeover = srcModule('bridge/partner_ops/takeover.rs')
  const grab = name => takeover.match(new RegExp(`const ${name}: &str = "([^"]*)";`))?.[1]
  assert.equal(grab('NO_PROFILE'), NEW_PROFILE)
  assert.equal(grab('NO_PROGRAM'), NEW_PROGRAM)
})

test('#6285 舊版電腦送來的舊句子，遠端操作與本機接手都顯示新頁名', async () => {
  assert.equal(modernClaudePage(OLD_PROFILE), NEW_PROFILE)
  assert.equal(modernClaudePage(OLD_PROGRAM), NEW_PROGRAM)
  assert.equal(opProgressView({ status: 'failed', detail: OLD_PROFILE }, { op: 'handover' }).text, `沒有成功：${NEW_PROFILE}`)
  const api = { claudeTakeoverRun: async () => ({ ok: false, stage: 'check', reason: OLD_PROGRAM }) }
  assert.equal((await runTakeover(api, 'p1', { pid: 1 }, () => {})).reason, NEW_PROGRAM)
})

test('#6285 對照只換這兩句：新句子與別的文字原樣', () => {
  assert.equal(modernClaudePage(NEW_PROFILE), NEW_PROFILE)
  assert.equal(modernClaudePage('自己寫的原因'), '自己寫的原因')
  assert.equal(modernClaudePage(undefined), '')
})
