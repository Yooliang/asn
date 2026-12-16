export const judgeTabFit = m => {
  const r = Math.round
  if (!m.full || m.full === '通知') return '第 4 格的字應是內頁標題，實際「' + m.full + '」'
  if (m.title !== m.full) return '按鈕應帶全名（title＝「' + m.full + '」），實際「' + m.title + '」'
  if (m.spanH > m.lineMax) return '「' + m.full + '」折行了（字高 ' + r(m.spanH) + '，單行上限 ' + r(m.lineMax) + '）'
  if (m.scrollW > m.clientW + 1) return '按鈕內容超出按鈕（內容寬 ' + m.scrollW + '、按鈕寬 ' + m.clientW + '）'
  if (m.expectIcon && !m.icon) return '找不到第 4 格的圖示'
  const ic = m.icon
  if (ic && ic.display !== 'none') {
    if (ic.width < 17 || ic.height < 17) return '圖示被擠扁（' + r(ic.width) + '×' + r(ic.height) + '）'
    if (ic.left < m.bLeft - 1 || ic.right > m.bRight + 1) return '圖示跑出按鈕（圖示 ' + r(ic.left) + '～' + r(ic.right) + '，按鈕 ' + r(m.bLeft) + '～' + r(m.bRight) + '）'
  }
  if (m.sLeft < m.bLeft - 1 || m.sRight > m.bRight + 1) return '字跑出按鈕'
  if (m.sLeft < m.bLeft + m.inset - 1 || m.sRight > m.bRight - m.inset + 1) return '字超出膠囊（字 ' + r(m.sLeft) + '～' + r(m.sRight) + '，膠囊 ' + r(m.bLeft + m.inset) + '～' + r(m.bRight - m.inset) + '）'
  if (m.bRight > m.W + 1) return '按鈕超出視窗'
  return ''
}
