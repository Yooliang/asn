import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { HEADLESS_ON_HINT, closedReasonOf, modernPageNames } from '../../ui/lib/partner/partner-launch-ui.mjs'
import { CLOSED_REASONS } from '../../ui/lib/partner/partner-ops.mjs'
import { briefWhy } from '../../ui/lib/partner/partner-menu.mjs'
import { launchFailedNoticeText } from '../../ui/lib/partner/partner-launch-notify.mjs'
import { remoteUpdateView } from '../../ui/lib/update/remote-update.mjs'
import { fetchView } from '../../ui/lib/mobile/mobile-device-login.mjs'
import { ENTRY_TEXT } from '../../ui/lib/account/auth-words.mjs'
import { opProgressView } from '../../ui/lib/partner/partner-ops.mjs'
import { launchProgressView, FAIL_PREFIX } from '../../ui/lib/mobile/mobile-launch.mjs'
import { SECURITY_PHONE_SECTIONS, SECURITY_TEXT } from '../../ui/lib/settings/security.mjs'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const read = rel => fs.readFileSync(root + rel, 'utf8').replace(/\r\n/g, '\n')
const OLD = {
  closedNoConsent: '到那台執行 asn-bridge remote on',
  noConfig: '這台還沒有開啟遠端管理，請到那台執行 asn-bridge remote on 後再試',
  notManaged: '這台的遠端管理沒開，請到那台執行 asn-bridge remote on 後再試',
  notManagedText: '那台沒有開遠端管理，請到那台執行 asn-bridge remote on',
  noWezterm: '這台找不到內建終端需要的 WezTerm，這次沒有開窗。請執行 asn-bridge remote on 後重新啟動 asn-bridge run 讓它自動下載，或自行安裝 wezterm（也可以用環境變數 ASN_WEZTERM_DIR 指到它）',
}
const NEW = {
  noConfig: `這台還沒有開啟遠端管理，請${HEADLESS_ON_HINT}後再試`,
  notManaged: `這台的遠端管理沒開，請${HEADLESS_ON_HINT}後再試`,
  notManagedText: `那台沒有開遠端管理，請${HEADLESS_ON_HINT}`,
  noWezterm: `這台找不到內建終端需要的 WezTerm，這次沒有開窗。請${HEADLESS_ON_HINT}，等這台跟上（約一分鐘）再重新啟動 asn-bridge run 讓它自動下載，或自行安裝 wezterm（也可以用環境變數 ASN_WEZTERM_DIR 指到它）`,
}

test('#7028 電腦端的提示共用一段字，跟前端的 HEADLESS_ON_HINT 逐字相同；各句照新句子寫', () => {
  assert.equal(read('app/src-tauri/src/cell_macros.rs').match(/macro_rules! headless_on_hint \{\s*\(\) => \{\s*"([^"]*)"/)?.[1], HEADLESS_ON_HINT)
  assert.equal(CLOSED_REASONS.headlessNoConsent, HEADLESS_ON_HINT)
  assert.notEqual(HEADLESS_ON_HINT, CLOSED_REASONS.noConsent, '有視窗那台的原因句不能一樣，不然兩個短句會撞在一起')
  const want = [
    ['app/src-tauri/src/bridge/launcher/hints.rs', 'pub const HEADLESS_NO_CONFIG: &str = concat!("這台還沒有開啟遠端管理，請", headless_on_hint!(), "後再試");'],
    ['app/src-tauri/src/shell/self_update.rs', 'pub const NOT_MANAGED: &str = concat!("這台的遠端管理沒開，請", headless_on_hint!(), "後再試");'],
    ['app/src-tauri/src/shell/login_phone/agent.rs', 'pub const NOT_MANAGED_TEXT: &str = concat!("那台沒有開遠端管理，請", headless_on_hint!());'],
    ['app/src-tauri/src/launch/local/headless_open.rs', 'concat!("這台找不到內建終端需要的 WezTerm，這次沒有開窗。請", headless_on_hint!(), "，等這台跟上（約一分鐘）再重新啟動 asn-bridge run 讓它自動下載，或自行安裝 wezterm（也可以用環境變數 ASN_WEZTERM_DIR 指到它）")'],
  ]
  for (const [file, line] of want) assert.ok(read(file).includes(line), `${file}：${line}`)
  assert.ok(ENTRY_TEXT.noCaps.includes(HEADLESS_ON_HINT), '手機授權的灰字也指到安全性頁')
})

test('#7028 沒有句子再叫人執行 asn-bridge remote on 打開遠端管理，也沒有句子指到網頁版去改這五項', () => {
  const hits = []
  const scan = dir => {
    for (const rel of fs.readdirSync(root + dir, { recursive: true })) {
      const file = `${dir}/${rel.replace(/\\/g, '/')}`
      if (!/\.(rs|mjs|js|html|md|sh)$/.test(file) || /_tests?\.rs$|\/tests\.rs$|\/vendor\//.test(file) || !fs.statSync(root + file).isFile()) continue
      if (file === 'app/ui/lib/partner/partner-launch-ui.mjs') continue
      read(file).split('\n').forEach((line, i) => {
        if (/執行\s*asn-bridge remote on(?![|\w])|先 asn-bridge remote on|（`asn-bridge remote on`）/.test(line)) hits.push(`${file}:${i + 1} 叫人執行 remote on`)
        if (/(?:執行|用|：)\s*`?asn-bridge remote (?:on|off)(?![|\w])/.test(line)) hits.push(`${file}:${i + 1} 叫人執行 remote on 或 off，現在開關不了（#7017）`)
        if (/網頁版 ASN 的「設定 → 安全性」/.test(line)) hits.push(`${file}:${i + 1} 指到網頁版`)
        if (/(?<!手機或)電腦版 ASN 的「設定 → 安全性」/.test(line)) hits.push(`${file}:${i + 1} 只指到電腦版，沒有說手機也能改（#7017）`)
      })
    }
  }
  for (const d of ['app/src-tauri/src', 'app/ui', 'docs', 'site_official/public']) scan(d)
  assert.deepEqual(hits, [])
})

test('#7028 舊版那台送來的四種舊句子，新版畫面都換成新句子：不開放原因、開夥伴失敗、更新結果、手機授權、重開恢復失敗、開新夥伴進度', () => {
  assert.equal(closedReasonOf({ launch_closed_reason: OLD.closedNoConsent }), `這台設備不開放開新夥伴：${HEADLESS_ON_HINT}`)
  assert.equal(launchFailedNoticeText('甲', OLD.noConfig).body, `「甲」沒有成功啟動。\n${NEW.noConfig}\n詳細原因寫在那台電腦的記錄檔裡。`)
  assert.equal(launchFailedNoticeText('甲', OLD.noWezterm).body, `「甲」沒有成功啟動。\n${NEW.noWezterm}\n詳細原因寫在那台電腦的記錄檔裡。`)
  assert.equal(remoteUpdateView({ N: { state: 'failed', detail: OLD.notManaged } }, 'N', true).title, NEW.notManaged)
  assert.equal(fetchView({ state: 'waiting', status: 'failed', detail: OLD.notManagedText }, 'claude').text, NEW.notManagedText)
  for (const op of ['restart', 'resume']) assert.equal(opProgressView({ op, status: 'failed', detail: OLD.noConfig }, { op }).text, `沒有成功：${NEW.noConfig}`)
  assert.equal(launchProgressView({ status: 'failed', detail: OLD.noConfig }, false).text, `${FAIL_PREFIX}${NEW.noConfig}`)
})

test('#7028 新句子原樣顯示；選單短句新舊兩種都是「那台沒開遠端管理」', () => {
  for (const s of Object.values(NEW)) assert.equal(modernPageNames(s), s)
  assert.equal(briefWhy(HEADLESS_ON_HINT), '那台沒開遠端管理')
  assert.equal(briefWhy(OLD.closedNoConsent), '那台沒開遠端管理')
  assert.ok(closedReasonOf({ launch_closed_reason: HEADLESS_ON_HINT }).length <= 120 + 12)
})

test('#7017 提示說的「允許我的其他設備」開頭那一項，手機和電腦的安全性頁都剛好有一項', () => {
  const start = HEADLESS_ON_HINT.match(/打開「([^」]+)」開頭的那一項$/)?.[1]
  assert.ok(start && HEADLESS_ON_HINT.startsWith('到手機或電腦版 ASN 的「設定 → 安全性」'))
  const phone = SECURITY_PHONE_SECTIONS.flatMap(s => s.rows)
  assert.deepEqual(phone.filter(r => r.label.startsWith(start)).map(r => r.key), ['remote_launch'])
  const desk = [...read('app/ui/lib/settings/settings-panel.mjs').matchAll(/<asn-setting-row[^>]*? label="([^"]+)"/g)].map(m => m[1])
  assert.deepEqual(desk.filter(l => l.startsWith(start)), ['允許我的其他設備替這台開新夥伴'])
  assert.ok(!Object.entries(SECURITY_TEXT).some(([k, v]) => typeof v === 'string' && k !== 'remoteLaunchPhone' && v.startsWith(start)))
})

test('#7017 只指到電腦版的上一版句子，新版畫面也換成手機或電腦都能改的句子', () => {
  const before = '到電腦版 ASN 的「設定 → 安全性」打開「允許我的其他設備替這台開新夥伴」'
  assert.equal(modernPageNames(`那台沒有開遠端管理，請${before}`), NEW.notManagedText)
  assert.equal(closedReasonOf({ launch_closed_reason: before }), closedReasonOf({ launch_closed_reason: HEADLESS_ON_HINT }))
  assert.equal(briefWhy(before), '那台沒開遠端管理')
})
