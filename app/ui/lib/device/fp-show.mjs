export const FP_SHOW_WINDOW_MS = 5 * 60_000

export const FP_SHOW_TEXT = {
  pcTitle: '核對這台電腦',
  pcHeading: '你的手機正在核對這台電腦',
  pcBody: '請用手機的相機，掃下面這個 QR Code。',
  pcFp: fp => `這台電腦的指紋　${fp}`,
  pcCountdown: ms => { const s = Math.max(0, Math.ceil((Number(ms) || 0) / 1000)); return `核對完成後，這個視窗會自己關起來（還剩 ${Math.floor(s / 60)} 分 ${s % 60} 秒）` },
  pcCancel: '取消核對',
  pcQrFailed: '暫時做不出 QR Code，請在手機上改用選的。',
  pcQrAlt: '這台電腦的指紋 QR Code',
}

export const groupFp16 = fp => (/^[0-9a-f]{16}$/.test(String(fp ?? '')) ? String(fp).match(/.{4}/g).join(' ') : '')

export function applyFpShow(fps, p) {
  if (typeof p?.id === 'string') { fps.id = p.id; fps.busy = false }
  if (Number.isFinite(p?.until)) fps.until = p.until
}
