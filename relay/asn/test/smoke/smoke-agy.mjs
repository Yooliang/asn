// agy（Gemini）型號清單探測共用的假資料與頁面內檢查（#2479 清債：原本在四支探測各抄一份）。
// 用的探測：dlaunchModels（電腦版開新夥伴）、dlaunchRemoteModels（電腦版替別台開）、mlaunchModels（手機開新夥伴＋切換模型）、switchModels（電腦版切換模型）。
// 假後台的 agent_models 用實機抓下來的樣本 src-tauri/tests/fixtures/agy-models/sample.txt；解析方式跟 Rust 的 agent_tools/models/parse.rs 一樣
// （agy：一行「代號<Tab>顯示名」）。這支沒有 import smoke-lib（探測檔不能 import smoke-lib，見 smoke-registry.mjs）。
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const agyText = fs.readFileSync(fileURLToPath(new URL('../../src-tauri/tests/fixtures/agy-models/sample.txt', import.meta.url)), 'utf8')
export const agyModels = agyText.split(/\r?\n/).filter(l => l.includes('\t')).map(l => { const [id, name] = l.split('\t'); return { id: id.trim(), name: (name ?? '').trim() } })
export const FIRST = agyModels[0]

// 各種狀態下那台回報的型號清單摘要
export const GEM_OK = { vendor: 'gemini', status: 'ok', models: agyModels }
export const GEM_GONE = { vendor: 'gemini', status: 'unavailable', code: 'not_logged_in', models: [] }
export const CLAUDE_NONE = { vendor: 'claude', status: 'unavailable', code: 'unsupported', models: [] }
export const GEM_STALE = { ...GEM_OK, stale: true, age_s: 900, code: 'timeout' }   // 清單是舊的：有「再查一次」，按了重新向後台問

// 那台電腦回報的啟動設定（有 launch_model 旗標）；noFlag＝舊版 ASN，沒有這個旗標
export const launcher = (extra = {}) => ({
  profiles: [{ id: 'claude', label: 'Claude', engine: 'claude', mode: 'window' }, { id: 'gemini', label: 'Gemini', engine: 'acp', mode: 'background' }],
  cwd_allow: ['D:/work'], launch_model: true, models: [GEM_OK, CLAUDE_NONE], ...extra,
})
export const noFlag = (() => { const { launch_model: _x, ...rest } = launcher(); return rest })()

// ─── 頁面內的檢查（需要先有 opts、fail；indent＝這幾行在樣板裡的縮排） ───
// 頁面裡的樣本常數：清單筆數、第一筆的代號與顯示名
export const GEM_CONSTS_JS = `const GEM_COUNT = ${agyModels.length}, FIRST = ${JSON.stringify(FIRST.id)}, FIRST_NAME = ${JSON.stringify(FIRST.name)};`

// Claude 型號下拉：不指定＋四個別名，順序 Fable、Opus、Sonnet、Haiku；orderMsg＝順序不對時的訊息開頭
export const claudeAliasesJs = (indent, orderMsg = '別名順序不對') => [
  `const o = opts();`,
  `if (o.length !== 5 || o[0] !== '不指定（照預設）') return fail('Claude 型號下拉應為不指定＋四個別名：' + o.join('、'));`,
  `if (!o.slice(1).every(x => x.endsWith('別名（最新版）'))) return fail('四個別名都要標「別名（最新版）」：' + o.join('、'));`,
  `if (!/fable/i.test(o[1]) || !/opus/i.test(o[2]) || !/sonnet/i.test(o[3]) || !/haiku/i.test(o[4])) return fail('${orderMsg}：' + o.join('、'));`,
].join(`\n${indent}`)

// Gemini 型號下拉：第一項是「不指定」、其後的筆數等於樣本的筆數（頁面裡要先有 GEM_COUNT）
export const geminiListJs = indent => [
  `const o = opts();`,
  `if (o[0] !== '不指定（照預設）') return fail('第一項應是「不指定（照預設）」：' + o[0]);`,
  `if (o.length !== 1 + GEM_COUNT) return fail('清單筆數不對：' + (o.length - 1) + '（應為 ' + GEM_COUNT + '）');`,
].join(`\n${indent}`)

// 手機／別台「讀不到型號清單」的說明文字（t＝說明的文字）
export const unavailableNoteJs = indent => [
  `if (!t.includes('讀不到型號清單：Gemini 還沒登入（到那台電腦登入後再試）')) return fail('說明不對：' + t);`,
  `if (!t.includes('那台電腦約每 10 分鐘會自己更新一次清單')) return fail('要說明那台會定期更新：' + t);`,
  `if (/not_logged_in|unavailable/.test(t)) return fail('代碼不該上畫面：' + t);`,
].join(`\n${indent}`)
