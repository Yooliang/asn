import { load } from './data.mjs'
import { buildTodoLanes, buildMatrix } from './model.mjs'
import { matrixView, lanesView, showStatus } from './view.mjs'

const $ = id => document.getElementById(id)
const FAIL = '暫時讀不到資料，請稍後重新整理。'

async function main() {
  const status = [$('matrix-status'), $('todo-status')]
  for (const el of status) showStatus(el, '讀取中…')
  try {
    const d = await load(['items', 'lanes', 'columns', 'rows', 'cells'])
    $('matrix-table').replaceChildren(matrixView(buildMatrix(d.columns, d.rows, d.cells)))
    $('todo-lanes').replaceChildren(lanesView(buildTodoLanes(d.lanes, d.items)))
    for (const el of status) showStatus(el, '')
  } catch (e) {
    console.info('[藍圖頁] 讀取資料失敗：', e)
    for (const el of status) showStatus(el, FAIL)
  }
}

main()
