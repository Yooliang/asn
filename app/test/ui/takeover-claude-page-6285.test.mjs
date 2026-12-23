import { test } from 'node:test'
import assert from 'node:assert/strict'
import { modernPageNames } from '../../ui/lib/partner/partner-launch-ui.mjs'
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

test('#6285 舊版電腦送來的舊句子，本機接手顯示新頁名', async () => {
  assert.equal(modernPageNames(OLD_PROFILE), NEW_PROFILE)
  assert.equal(modernPageNames(OLD_PROGRAM), NEW_PROGRAM)
  const api = { claudeTakeoverRun: async () => ({ ok: false, stage: 'check', reason: OLD_PROGRAM }) }
  assert.equal((await runTakeover(api, 'p1', { pid: 1 }, () => {})).reason, NEW_PROGRAM)
  const oldCwd = '工作資料夾（/home/u/工作）不在這台電腦允許的清單內，原本的視窗沒有關閉。請到這台的 設定 → 啟動設定，在「可以開新夥伴的資料夾」加上它，再按一次接手'
  const cwdApi = { claudeTakeoverRun: async () => ({ ok: false, stage: 'check', reason: oldCwd }) }
  assert.equal((await runTakeover(cwdApi, 'p1', { pid: 1 }, () => {})).reason, oldCwd.replace('設定 → 啟動設定', '設定 → 安全性'))
})

test('#6285 對照只換這兩句：新句子與別的文字原樣', () => {
  assert.equal(modernPageNames(NEW_PROFILE), NEW_PROFILE)
  assert.equal(modernPageNames('自己寫的原因'), '自己寫的原因')
  assert.equal(modernPageNames(undefined), '')
})
