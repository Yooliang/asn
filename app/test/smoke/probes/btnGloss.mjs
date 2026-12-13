import { SKIN_PAIRS } from '../smoke-skins.mjs'
import { CATCH_END_JS, SLEEP_JS } from '../smoke-probe-js.mjs'

export const btnGlossProbeSource = skin => `(async () => {
  try {
  ${SLEEP_JS}
  const skin = ${JSON.stringify(skin)};
  for (let i = 0; i < 50 && document.documentElement.dataset.skin !== skin; i++) await sleep(100);
  if (document.documentElement.dataset.skin !== skin) return { ok: false, why: '外觀沒套上：' + document.documentElement.dataset.skin };
  const host = document.body.appendChild(document.createElement('div'));
  const make = cls => { const b = host.appendChild(document.createElement('button')); b.type = 'button'; b.className = cls; b.textContent = '鈕'; return getComputedStyle(b) };
  const paint = v => { const d = host.appendChild(document.createElement('div')); d.style.backgroundColor = v; return getComputedStyle(d).backgroundColor };
  const faces = { 次要: make('asn-btn lv-secondary'), 主要: make('asn-btn lv-primary'), 危險: make('asn-btn lv-secondary st-danger') };
  const bare = { 文字鈕: make('asn-btn lv-text'), 不能做: make('asn-btn lv-secondary st-blocked') };
  for (const [name, s] of Object.entries(bare)) if (s.backgroundImage !== 'none') return { ok: false, why: name + '不該有底圖：' + s.backgroundImage };
  if (skin === 'aero') {
    const want = { 次要: 'rgb(223, 234, 246)', 主要: 'rgb(26, 108, 196)', 危險: 'rgb(245, 203, 199)' };
    for (const [name, s] of Object.entries(faces)) if (!s.backgroundImage.startsWith('linear-gradient') || !s.backgroundImage.includes(want[name])) return { ok: false, why: 'Aero 的' + name + '鈕沒有玻璃漸層：' + s.backgroundImage };
    return { ok: true, why: 'Aero 三種鈕都有玻璃漸層' };
  }
  const flat = { 次要: paint('var(--panel)'), 主要: paint('var(--accent)'), 危險: paint('var(--panel)') };
  for (const [name, s] of Object.entries(faces)) {
    if (s.backgroundImage !== 'none') return { ok: false, why: skin + ' 的' + name + '鈕不該有漸層：' + s.backgroundImage };
    if (s.backgroundColor !== flat[name]) return { ok: false, why: skin + ' 的' + name + '鈕底色變了：' + s.backgroundColor + ' 應為 ' + flat[name] };
  }
  if (faces.次要.borderTopColor !== paint('var(--line)')) return { ok: false, why: skin + ' 的次要鈕框線變了：' + faces.次要.borderTopColor };
  return { ok: true, why: skin + ' 三種鈕維持平面原色' };
  ${CATCH_END_JS}`

const scenarios = SKIN_PAIRS.flatMap(([skin, label]) => {
  const s = skin ? { skin } : {}
  return [
    { name: `list-btngloss-${label}`, page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, ...s }, ready: '#app.win', probe: { btnGloss: label } },
    { name: `m-btngloss-${label}`, page: 'pages/m/m.html', state: { signedIn: true, ...s }, ready: '#app.m', probe: { btnGloss: label } },
  ]
})

export default {
  key: 'btnGloss',
  kind: '三套外觀的共用按鈕底色',
  source: probe => btnGlossProbeSource(probe.btnGloss),
  scenarios,
}
