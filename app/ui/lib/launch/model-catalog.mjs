// 開新夥伴 UI 用模型清單（瀏覽器可載入；勿 import Node 模組）。
// 與 shared/launcher-profiles.mjs 的 MODEL_CATALOG 保持同步（test/ui/partner.test.mjs 會比對）。

import { t } from '../i18n/t.mjs'
import { CLAUDE_ALIASES, CLAUDE_ALIAS_LABEL } from './remote-models.mjs'

/** @typedef {'window'|'background'} LaunchMode */

export const MODEL_CATALOG = [
  { id: 'claude', toolId: 'claude', profileId: 'claude', label: 'Claude', mode: 'window', modeLabel: '開在 ASN 終端，可以收發信', channels: { term: { status: 'window', why: '開在 ASN 終端，靠 ASN 外掛收發信' }, acp: { status: 'no', why: 'Claude 不支援' }, pi: { status: 'untested', why: 'pi 可以用 Claude 訂閱登入' } } },
  { id: 'codex', toolId: 'codex', profileId: 'codex', label: 'Codex', mode: 'window', modeLabel: '開在 ASN 終端', channels: { term: { status: 'window', why: '開在 ASN 終端' }, acp: { status: 'no', why: 'Codex 不支援' }, pi: { status: 'untested', why: 'pi 有 openai-codex 提供者' } } },
  { id: 'gemini', toolId: 'agy', profileId: 'gemini', label: 'Gemini', mode: 'background', modeLabel: '沒有畫面，收到信才起來', channels: { term: { status: 'noinbox', why: '可以開在 ASN 終端，但收不到信' }, acp: { status: 'ok', why: '沒有畫面，可以收發信' }, pi: { status: 'untested', why: 'pi 可以用 Google AI Ultra 訂閱或 Gemini 金鑰' } } },
  { id: 'grok', toolId: 'grok', profileId: 'grok', label: 'Grok', mode: 'background', modeLabel: '沒有畫面，收到信才起來', channels: { term: { status: 'noinbox', why: '可以開在 ASN 終端，但收不到信' }, acp: { status: 'ok', why: '沒有畫面，可以收發信' }, pi: { status: 'untested', why: 'pi 有 xai 提供者' } } },
  { id: 'deepseek', toolId: 'dsh', profileId: 'deepseek', label: 'DeepSeek', mode: 'background', modeLabel: t('launch.own_mode'), channelOnly: true, channels: { term: { status: 'no', why: t('launch.own_no_term') }, acp: { status: 'ok', why: t('launch.own_background') }, pi: { status: 'ok', why: t('launch.own_or_pi') } } },
  { id: 'minimax', toolId: 'mcode', profileId: 'minimax', label: 'MiniMax', mode: 'background', modeLabel: t('launch.own_mode'), channelOnly: true, channels: { term: { status: 'no', why: t('launch.own_no_term') }, acp: { status: 'ok', why: t('launch.own_background') }, pi: { status: 'ok', why: t('launch.own_or_pi') } } },
  { id: 'pi', toolId: 'pi', profileId: 'pi', label: 'pi', mode: 'window', modeLabel: '開在 ASN 終端', foregroundOnly: true, channelOnly: true, channels: { term: { status: 'window', why: '開在 ASN 終端，靠 pi 擴充收發信' }, acp: { status: 'no', why: 'pi 不支援' }, pi: { status: 'ok', why: '可以切換提供者和模型' } } },
]

export const isTermProfile = p => p?.mode === 'term' || (typeof p?.id === 'string' && MODEL_CATALOG.some(m => p.id === `${m.id}-term`))

export const CHANNEL_LABEL = { acp: 'acp通道', pi: 'asn終端（pi shell）', term: 'asn終端（原生 cli）' }
export const CHANNEL_STATUS_TEXT = { ok: '可用', window: '開在 ASN 終端', noinbox: '收不到信', untested: '可以試試看', no: '不支援' }
export function channelRows(row) {
  const ch = row?.channels
  if (!ch || typeof ch !== 'object') return []
  const rows = Object.keys(CHANNEL_LABEL).filter(k => ch[k]).map(k => ({ key: k, label: CHANNEL_LABEL[k], status: ch[k].status, statusText: CHANNEL_STATUS_TEXT[ch[k].status] ?? '', why: String(ch[k].why ?? ''), recommended: false }))
  const best = rows.find(r => r.status === 'ok')   // 依優先序第一個「可用」的就是推薦；都沒有就不標
  if (best) best.recommended = true
  return rows
}

/**
 * 開新夥伴的「模型」清單只列廠家（擁有者 10/27：pi 是通道，不是廠家）。目錄上 channelOnly 的（pi）不列進廠家清單，只在「運行」的「經 pi」出現。
 * 目錄裡仍留著 pi 這一列，因為後端啟動設定的 profile 叫 pi，經 pi 開的時候要用它。
 */
export const vendorRows = rows => (Array.isArray(rows) ? rows : []).filter(r => r && !r.channelOnly)

/**
 * 開新夥伴的「運行」四選一（#351，擁有者 10/27：開終端不是獨立功能，是開新夥伴的一個選項；名稱 #931 擁有者 11/06 定案，手機與電腦版共用）。
 * 順序＝優先序（#931 擁有者 11/07 定：asn終端優先，Claude 在 pi 已登入時也不再預設經 pi）：
 *   term asn終端（原生 cli）＞ acp acp通道（無介面）＞ pi asn終端（pi shell）＞ self 原始 cli 視窗（始終不能選，只顯示說明與接手入口）。
 *   例外：term 收不到信時（Grok／Gemini 開在 ASN 終端）不當預設，改用下一個能選的；都不行才用它。
 * row：目錄列（有 channels 與 toolId）；local：選的是這台電腦；piInstalled：這台偵測到 pi；piReady：ASN 已能帶提供者／模型開 pi（0.1.90 起）。
 * 回 { options: [{ key, label, ok, why, note }], selected }；selected＝依序第一個 ok 的（收不到信的 term 排到最後；沒有就 null）。
 * why／note 會直接顯示在畫面上（#931 文案規則：給使用者能據以行動的話，不寫議題編號、版本、內部原因）。
 */
export const RUN_OPTION_LABEL = { acp: 'acp通道（無介面）', pi: 'asn終端（pi shell）', term: 'asn終端（原生 cli）', self: '原始 cli 視窗' }
const TERM_PROFILES = ['grok', 'agy']   // asn終端只收這兩個（launch/term.rs resolve_command）
// remoteTerm：別台的啟動器摘要有這一家的 asn終端（<id>-term，mode: term），可以遠端開進那台的 asn終端（#931 PR-2）；沒有就照舊「只能在那台電腦上開」
export function runOptions(row, { local = false, piInstalled = false, piReady = false, remoteTerm = false } = {}) {
  const ch = row?.channels ?? {}
  const st = k => ch[k]?.status
  const why = k => String(ch[k]?.why ?? '')
  const isPiItself = row?.id === 'pi'
  const opt = (key, ok, reason, note = '') => ({ key, label: RUN_OPTION_LABEL[key], ok, why: ok ? '' : reason, note })
  const acpOk = st('acp') === 'ok'
  const piOk = st('pi') !== undefined && st('pi') !== 'no' && piInstalled && (isPiItself || piReady)
  // piReady 為 false＝這台的 ASN 還不能帶提供者和模型開 pi（0.1.90 以前）
  const piWhy = st('pi') === 'no' || st('pi') === undefined ? (why('pi') || '這個模型不支援') : !piInstalled ? '這台電腦沒偵測到 pi（PATH 和 npm、pnpm、scoop 的安裝資料夾都找過）；剛裝好的話，把 ASN 關掉重開再試' : '這台的 ASN 版本太舊，更新後才能用'
  // 終端：Claude、Codex、pi 走開窗點（終端服務開著就開進 ASN 終端，沒開退回原生主控台；別台設備也能遠端開）；Grok、Gemini 要在這台、或那台回報了它的終端設定才算能開
  const termWindow = st('term') === 'window'
  const termWez = ['ok', 'noinbox'].includes(st('term')) && TERM_PROFILES.includes(row?.toolId)
  const termOk = termWindow || (termWez && (local || remoteTerm))
  const termWhy = termWez ? '只能在那台電腦上開' : (why('term') || '不支援')
  const termNote = termWindow ? '開在 ASN 終端，可以看畫面、喚醒' : termWez && st('term') === 'noinbox' ? (local ? '收不到信，只能看畫面、送字；也只能在這台電腦上開' : '收不到信，開在那台電腦的 ASN 終端，只能看畫面、送字') : ''
  const selfNote = row?.id === 'claude' ? '自己開 claude，裝了 ASN 外掛就會出現在名單上' : isPiItself ? '自己開 pi，裝了 ASN 擴充就會出現在名單上' : '已開著的可以用「接手已開著的終端視窗」接進來'
  const options = [
    opt('term', termOk, termWhy, termOk ? termNote : ''),
    opt('acp', acpOk, why('acp') || '這個模型不支援'),
    opt('pi', piOk, piWhy),
    opt('self', false, '要自己開，不能從這裡開', selfNote),   // 擁有者 10/27 #723：這一項始終不能選，只顯示說明
  ]
  // 預設：優先序第一個能選的，但收不到信的 term 不搶預設（排到最後）；三條都不行就沒有預設（null），開啟按鈕要反灰
  const mailless = o => o.key === 'term' && st('term') === 'noinbox'
  const first = options.find(o => o.ok && !mailless(o)) ?? options.find(o => o.ok)
  return { options, selected: first ? first.key : null }
}

/**
 * 目錄上沒有的項目（自訂設定）的「運行」：只看那台回報的 mode，背景＝acp通道、其餘＝asn終端（原生 cli）。
 * 手機（mobile-launch.mjs launchRun）與電腦版（list.js partnerRun）共用這一份（#931）。回 { options, selected }
 */
export function customRunOptions(row) {
  const bg = row?.mode === 'background'
  return {
    options: [
      { key: 'acp', label: RUN_OPTION_LABEL.acp, ok: bg, why: bg ? '' : '這個設定不支援', note: '' },
      { key: 'term', label: RUN_OPTION_LABEL.term, ok: !bg, why: bg ? '這個設定只能用 acp通道' : '', note: '' },
    ],
    selected: bg ? 'acp' : 'term',
  }
}

/**
 * Claude 可切換的模型（對話中途換模型用；--model 接受這些別名）。
 * family 用來和啟動參數裡的 --model 比對（別名 opus、完整名稱 claude-opus-4-5、帶 [1m] 後綴都算同一家）。
 */
const capital = s => s.charAt(0).toUpperCase() + s.slice(1)
/**
 * Claude 切換模型的選項（#2355 D1）：Claude CLI 沒有列型號的指令，所以只放別名（fable、opus、sonnet），別名永遠指向最新版。
 * family 用來和啟動參數裡的 --model 比對（別名 opus、完整名稱 claude-opus-4-5、帶 [1m] 後綴都算同一家）；
 * 不在別名裡的（例如 haiku）認不得就原樣顯示啟動參數。
 */
export const CLAUDE_ALIAS_MODELS = Object.freeze(CLAUDE_ALIASES.map(id => Object.freeze({ id, family: id, label: capital(id) })))

/**
 * 「切換模型」共用的型號清單（#539 之四，#1556 第 4 點：兩邊是同一份）。
 * engine：claude／pi／gemini／grok／codex…（ACP 工作者用名單上的 engine，例如 gemini）。
 * 只有 Claude 有固定的別名清單；pi 沒有固定清單：傳入向 pi 查到的清單（pi-models.mjs 的 cleanPiModels 結果），原樣回傳。
 * Gemini（agy）的清單改向本機讀（remote-models.mjs 的 modelState，#2355），這裡回空陣列。
 * 回 [{ id, label }]；回空陣列＝這裡沒有清單，畫面退回手動輸入代號（grok、codex 目前如此）。
 */
export function switchModelsFor(engine, { piModels = null } = {}) {
  switch (String(engine ?? '').toLowerCase()) {
    case 'claude': return CLAUDE_ALIAS_MODELS
    case 'pi': return Array.isArray(piModels) ? piModels : []
    default: return []
  }
}

/**
 * 開新夥伴第 2 頁「型號」（#539 之四、#2355）：選完廠牌與運行後，這家有清單才出現（預設＝不指定，照原本的開法）。
 * 只有開在這台電腦才能選（別台要改後台開窗表，是 #2355 P4）；呼叫端自己判斷是不是這台，這裡不看。
 * Claude 只在開成視窗時帶 --model，清單是別名；Gemini 只在內建通道時記下型號，清單向本機讀。
 * 跟後端 launch_model_plan（launch/local.rs）同一個判斷：內建通道（背景）照記；開成視窗只認 profile 明寫 engine "claude" 或 "codex"，
 * 沒寫 engine 的自訂 profile 後端會回錯誤，所以不出下拉，改寫一句說明。
 * Codex（#2353 第④階段）：只有本機對話框有下拉（remote 為 true 時回沒有）；型號只在建新對話時套用，接舊對話時後端不套用並在開窗結果說明。engine＝這次要用的 profile 的 engine（partner-launch-ui.mjs 的 localProfileEngine）。
 * 回 { show, kind: 'aliases'|'list'|'', vendor, models, note }；kind 'list' 的清單要向本機讀（vendor 是 agent_models 的廠牌），models 先給空的。
 */
export const LAUNCH_MODEL_RUN = { claude: 'term', codex: 'term', gemini: 'acp' }
/** 只有開在這台電腦才能選型號的廠牌（別台的後端還不收這家的型號：#2353 第④階段 Codex 先只開本機對話框） */
const LOCAL_ONLY_VENDORS = ['codex']
export const NO_ENGINE_NOTE = '這個啟動設定沒有寫明是哪一家，不能指定型號'
// 視窗開法只認 profile 明寫 engine 與這一家同名（claude→claude、codex→codex），背景（內建通道）不看
const engineAccepts = (vendorId, run, engine) => run === 'acp' || engine === vendorId
export function launchModelChoices(vendorId, run, { engine = '', remote = false } = {}) {
  const none = { show: false, kind: '', vendor: '', models: [], note: '' }
  if (LAUNCH_MODEL_RUN[vendorId] !== run) return none
  if (remote && LOCAL_ONLY_VENDORS.includes(vendorId)) return none
  if (!engineAccepts(vendorId, run, engine)) return engine === '' ? { ...none, note: NO_ENGINE_NOTE } : none
  if (vendorId === 'claude') return { show: true, kind: 'aliases', vendor: '', models: CLAUDE_ALIAS_MODELS.map(m => ({ id: m.id, label: `${m.label}・${CLAUDE_ALIAS_LABEL}` })), note: '' }
  return { show: true, kind: 'list', vendor: vendorId, models: [], note: '' }
}
