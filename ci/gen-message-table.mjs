import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMainScript } from '../build/lib/root.mjs'
import { MESSAGES, D_THRESHOLDS, PUSH_THRESHOLD, LEVEL_NAME, LEVELS, PLACE_NAME } from '../app/ui/lib/notice/message-table.mjs'
import { enterD, pushLevel } from '../app/ui/lib/notice/notify.mjs'

export const DOC_PATH = 'docs/通知總表.md'

const PUSH_NAME = { off: '不通知', page: '只進通知分頁', push: '跳鎖屏' }
const cell = s => String(s ?? '').replace(/\|/g, '／').replace(/\n/g, ' ')
const list = a => (a.length ? a.join('、') : '—')

export function renderMessageTable(table = MESSAGES, thresholds = D_THRESHOLDS, push = PUSH_THRESHOLD) {
  const lines = [
    '# 通知總表',
    '',
    '> 這份由 `app/ui/lib/notice/message-table.mjs` 用 `node ci/gen-message-table.mjs` 產生，不要手改；改表之後重新產生，守門測試 `app/test/ui/notify-table.test.mjs` 會比對。規則見 [畫面規範](畫面規範.md) 4A-5。',
    '',
    'ASN 不在前面時：有「背景」的列改走背景通道；秒數是 0（要回答才消失，例如選項框）的列另外照常放在位置上，背景通道是額外加的，不是取代。',
    '',
    '位置：' + Object.entries(PLACE_NAME).map(([k, v]) => `${k} ${v}`).join('、') + '。',
    '',
    '進通知分頁的門檻（優先序大於等於它才進）：' + LEVELS.map(l => `${LEVEL_NAME[l]} ${thresholds[l]}`).join('、') + `；跳鎖屏的推送門檻 ${push}（使用者調整後的分數大於等於它才推，小於 0 不通知）。`,
    '',
    '| 鍵 | 來源 | 位置（備援序） | 同時 | 入口 | 背景 | 後台已寄 | 等級 | 優先序 | 可調 | 秒數 | 進通知分頁 | 推送 | 文字 | 何時出現 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ]
  for (const r of table) {
    const seconds = r.remote ? '—' : r.seconds === 0 ? '不自己消失' : r.seconds === 'auto' ? '依字數 6～12' : r.seconds
    const text = r.remote ? '（後台寄）' : r.title ? `${r.title} ／ ${r.text}` : r.text
    lines.push('| ' + [
      `\`${r.key}\``, r.remote ? '後台' : r.backend ? '本機＋後台' : '本機', r.place.join('、否則 '), list(r.also), r.entry || '—', r.background || '—', r.backend ? `\`${r.backend}\`` : '—',
      LEVEL_NAME[r.level], r.priority, r.adjustable ? '是' : '否', seconds, r.remote ? '後台寫' : enterD(r, thresholds) ? '是' : '否', r.backend ? PUSH_NAME[pushLevel(r.priority, push)] : '—', cell(text), cell(r.when),
    ].join(' | ') + ' |')
  }
  return lines.join('\n') + '\n'
}

const here = fileURLToPath(import.meta.url)
if (isMainScript(import.meta.url)) {
  const out = path.join(path.dirname(here), '..', DOC_PATH)
  fs.writeFileSync(out, renderMessageTable())
  console.log('已寫入', DOC_PATH)
}
