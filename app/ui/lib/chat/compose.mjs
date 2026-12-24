// 對話輸入框 placeholder 與 title 提示（純邏輯，供 ChatPane 與測試共用）。
import { t } from '../i18n/t.mjs'
import { normalizeMode } from '../roster/merge.mjs'

export const composeHintFull = () => t('compose.hint')
export const composeHintMerged = () => t('compose.hint_short')

/** 輸入框 placeholder：整合模式右側較窄，用較短的一句；分離模式維持完整提示 */
export function composePlaceholder(winMode) {
  return normalizeMode(winMode) === 'merged' ? composeHintMerged() : composeHintFull()
}

/** 滑過輸入框時顯示的完整操作說明（整合模式 placeholder 較短時用） */
export function composeHintTitle(winMode) {
  return normalizeMode(winMode) === 'merged' ? composeHintFull() : ''
}

// 看別台夥伴的終端時（電腦版，#1288）：輸入框直接打進那個終端，按鈕與提示字跟著換
export const SEND_LABEL = '傳送'
export const SEND_LABEL_TERM = '送出'
/** 看別台電腦的終端、還沒開始打字：送出才會連到那台電腦（#1647；0.2.33 起那台不再跳確認框）；已經在打字就用下面那句 */
// 原本藍色狀態列上的「看的是哪台、哪位」併進這句（#1865）；寫短一點，360 寬的手機也看得完整
export const composeRemoteHint = (name, machine = '') => machine
  ? t('compose.remote_on', { device: machine, name: name || t('compose.this_partner') })
  : t('compose.remote', { name: name || t('compose.this_partner') })
/** 終端畫面時輸入框的提示字（#2762：正在打字時底部條不再寫字，「字會打到哪一台」改由這句講）。
 *  別台的終端寫機器名：「直接輸入至終端 demo（辦公室）」；本機的終端沒有機器名，只寫名字：「直接輸入至終端 demo」。
 *  句子是擁有者 2026-12-06 選定的：手機 360 寬復古外觀的輸入框剛好放得下（字寬 237、可用寬 240），再加字會被截 */
export const composeTermHint = (name, machine = '') => machine
  ? t('compose.term_on', { device: machine, name: name || t('compose.this_partner') })
  : t('compose.term', { name: name || t('compose.this_partner') })
