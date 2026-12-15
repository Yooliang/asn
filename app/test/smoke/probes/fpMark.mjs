import { DEVICE_ROWS_JS, OK_CATCH_END_JS, SLEEP_JS, VIS_RECT_JS } from '../smoke-probe-js.mjs'

export const fpMarkProbeSource = () => `(async () => {
  try {
  ${SLEEP_JS}
  ${VIS_RECT_JS}
  ${DEVICE_ROWS_JS}
  const row = name => rows.find(r => (r.querySelector('.dv-name')?.textContent ?? '').trim() === name);
  for (const r of rows) {
    const t = r.textContent;
    if (/已確認|未確認|已登入|未安裝|還沒收到/.test(t)) return { ok: false, why: '列上還有膠囊或狀態那一行：' + t.trim().slice(0, 60) };
    if (r.querySelector('.dv-line')) return { ok: false, why: '列上還有狀態那一行' };
  }
  const expect = [['擁有者的手機', 'remembered', '已記住指紋 ', ''], ['舊手機', 'unknown', '還沒記住指紋', 'alert']];
  const colors = new Set();
  for (const [name, cls, label, badge] of expect) {
    const r = row(name);
    if (!r) return { ok: false, why: '找不到「' + name + '」那一列' };
    const m = r.querySelector('.fpm');
    if (!m) return { ok: false, why: name + ' 沒有指紋圖示' };
    if (!m.classList.contains(cls)) return { ok: false, why: name + ' 的指紋圖示應該是 ' + cls };
    const al = m.getAttribute('aria-label') || '';
    if (!al.startsWith(label) || m.getAttribute('title') !== al) return { ok: false, why: name + ' 的說明不對：' + al };
    if (m.getBoundingClientRect().width < 16) return { ok: false, why: name + ' 的指紋圖示太小或沒畫出來' };
    const b = m.querySelector('.fpm-badge');
    if (!!badge !== !!b) return { ok: false, why: name + (badge ? ' 少了角落的記號（不能只靠顏色）' : ' 不該有角落的記號') };
    if (badge === 'alert' && b.querySelectorAll('path').length !== 2) return { ok: false, why: name + ' 的記號應該是「!」' };
    if (badge === 'check' && b.querySelectorAll('path').length !== 1) return { ok: false, why: name + ' 的記號應該是勾' };
    colors.add(getComputedStyle(m).color);
  }
  if (colors.size !== 2) return { ok: false, why: '兩種狀態的顏色要不同' };
  const pc = row('辦公室');
  if (pc && pc.querySelector('.fpm')) return { ok: false, why: '電腦那一列不該有指紋圖示（電腦版只有手機有指紋）' };
  const al = row('擁有者的手機').querySelector('.fpm').getAttribute('aria-label');
  if (!/已記住指紋 [0-9a-f]{4} [0-9a-f]{4}$/.test(al)) return { ok: false, why: '電腦版的說明要帶 8 碼指紋：' + al };
  ${OK_CATCH_END_JS}`

export default {
  key: 'fpMark',
  kind: '設備列指紋圖示檢查',
  source: () => fpMarkProbeSource(),
}
