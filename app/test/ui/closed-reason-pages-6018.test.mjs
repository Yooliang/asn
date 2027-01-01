import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CLOSED_REASONS, REASON, closedWhy } from '../../ui/lib/partner/partner-ops.mjs'
import { briefWhy } from '../../ui/lib/partner/partner-menu.mjs'
import { closedByDevice, closedReasonOf, modernPageNames } from '../../ui/lib/partner/partner-launch-ui.mjs'
import { REMOTE_NO_VIEW_NOTE } from '../../ui/lib/launch/open-wait.mjs'
import { srcModule } from '../helpers/rs-module.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const UI = path.join(here, '../../ui')
const OLD_CONSENT = '到那台的 設定 → 視窗與系統匣，勾「允許我的其他設備替這台開新夥伴」'
const OLD_CONSENT_SECURITY = '到那台的 設定 → 安全性，勾「允許我的其他設備替這台開新夥伴」'
const OLD_HEADLESS = '到電腦版 ASN 的「設定 → 安全性」打開「允許我的其他設備替這台開新夥伴」'
const OLD_CWD = '到那台的 設定 → 啟動設定，在「可以開新夥伴的資料夾」加上資料夾'
const OLD_TAKEOVER = '工作資料夾（/home/u/工作）不在這台電腦允許的清單內，原本的視窗沒有關閉。請到這台的 設定 → 啟動設定，在「可以開新夥伴的資料夾」加上它，再按一次接手'

test('#6018 新句子：開新夥伴被擋、看不到畫面的說明都指向「設定 → 安全性」', () => {
  assert.equal(CLOSED_REASONS.noConsent, '到那台的 設定 → 安全性，勾「允許我的其他設備替你的電腦開新夥伴」')
  assert.equal(CLOSED_REASONS.noCwd, '到那台的 設定 → 安全性，在「可以開新夥伴的資料夾」加上資料夾')
  assert.match(REASON.closed, /設定 → 安全性，勾「允許我的其他設備替你的電腦開新夥伴」/)
  assert.match(REMOTE_NO_VIEW_NOTE, /設定 → 安全性，勾「允許我的其他設備替你的電腦開新夥伴」/)
})

test('#6018 舊版電腦送來的舊句子：照樣顯示成新頁名與原本的短句', () => {
  assert.equal(closedWhy({ launch_closed_reason: OLD_CONSENT }), CLOSED_REASONS.noConsent)
  assert.equal(closedWhy({ launch_closed_reason: OLD_CONSENT_SECURITY }), CLOSED_REASONS.noConsent)
  assert.equal(closedWhy({ launch_closed_reason: OLD_HEADLESS }), CLOSED_REASONS.headlessNoConsent)
  assert.equal(closedWhy({ launch_closed_reason: OLD_CWD }), CLOSED_REASONS.noCwd)
  assert.equal(briefWhy(OLD_CONSENT), '那台沒勾開新夥伴的允許')
  assert.equal(briefWhy(OLD_CONSENT_SECURITY), '那台沒勾開新夥伴的允許')
  assert.equal(briefWhy(OLD_HEADLESS), '那台沒開遠端管理')
  assert.equal(briefWhy(OLD_CWD), '那台白名單是空的')
  assert.equal(closedReasonOf({ launch_closed_reason: OLD_CONSENT }, 'x'), closedByDevice(CLOSED_REASONS.noConsent))
  assert.equal(closedReasonOf({ launch_closed_reason: OLD_CONSENT_SECURITY }, 'x'), closedByDevice(CLOSED_REASONS.noConsent))
  assert.equal(closedReasonOf({ launch_closed_reason: OLD_HEADLESS }, 'x'), closedByDevice(CLOSED_REASONS.headlessNoConsent))
  assert.equal(closedReasonOf({ launch_closed_reason: OLD_CWD }, 'x'), closedByDevice(CLOSED_REASONS.noCwd))
  assert.equal(modernPageNames(OLD_TAKEOVER), OLD_TAKEOVER.replace('設定 → 啟動設定', '設定 → 安全性'))
})

test('#6018 舊句子對照只換頁名：別的文字與已經是新頁名的句子原樣', () => {
  assert.equal(modernPageNames(CLOSED_REASONS.noConsent), CLOSED_REASONS.noConsent)
  assert.equal(modernPageNames('自己寫的原因'), '自己寫的原因')
  assert.equal(modernPageNames('到 設定 → 視窗與系統匣 打開別的開關'), '到 設定 → 視窗與系統匣 打開別的開關')
  assert.equal(modernPageNames(undefined), '')
})

test('#6018 電腦端三句與前端常數表逐字相同，且不再指向舊頁名', () => {
  const hints = srcModule('bridge/launcher/hints.rs')
  const grab = name => hints.match(new RegExp(`pub const ${name}: &str = "([^"]*)";`))?.[1]
  assert.equal(grab('CLOSED_NO_CONSENT'), CLOSED_REASONS.noConsent)
  assert.equal(grab('CLOSED_NO_CWD'), CLOSED_REASONS.noCwd)
  const takeover = srcModule('bridge/partner_ops/takeover.rs')
  assert.ok(takeover.includes('請到這台的 設定 → 安全性，在「可以開新夥伴的資料夾」加上它'))
  assert.ok(!takeover.includes('設定 → 啟動設定，在「可以開新夥伴的資料夾」'))
  const login = srcModule('agent_setup/device_login.rs')
  assert.ok(!/AGY_LOGIN_HINT: &str = "[^"]*啟動設定/.test(login))
  assert.match(login, /AGY_LOGIN_HINT: &str = "[^"]*進階設定→Gemini/)
})

test('#6018 介面程式裡不再有指向舊頁名去改這幾項的字（舊句子對照除外）', () => {
  const offenders = []
  for (const file of fs.readdirSync(UI, { recursive: true }).filter(f => f.endsWith('.mjs'))) {
    const rel = file.replaceAll('\\', '/')
    const text = fs.readFileSync(path.join(UI, file), 'utf8')
    if (/設定 ?→ ?視窗與系統匣，勾「允許/.test(text) || /設定 ?→ ?啟動設定/.test(text)) offenders.push(rel)
  }
  assert.deepEqual(offenders, [])
})
