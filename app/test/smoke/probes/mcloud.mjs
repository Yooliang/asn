// 冒煙探測「手機設備列雲端標示檢查」（probe.mcloud）。test/smoke/probes/ 底下的檔案由 smoke-registry.mjs 自動收集（#1540）
import { OK_END_JS, SLEEP_JS, deviceBtnJs } from '../smoke-probe-js.mjs'

export const mcloudProbeSource = () => `(async () => {
  ${SLEEP_JS}
  ${deviceBtnJs()}
  btn.click();
  await sleep(500);
  // 不點進任何一台：進設備頁時就會把各台的帳號回報讀進來（#930）；等兩個雲端代理（Grok、Claude）標上雲端（最多 3 秒），再多等一下讓預讀的回報都讀完：
  // 舊規則會在讀完之後把沒有帳號回報的 Aegis、日本VM 改標雲端（#2867 起只有大廠的雲端代理標雲端）
  const tagged = () => [...document.querySelectorAll('.m-dv-row .m-dv-rs')].filter(e => e.textContent.includes('雲端')).length;
  for (let i = 0; i < 30 && tagged() < 2; i++) await sleep(100);
  await sleep(1000);
  const rows = [...document.querySelectorAll('.m-dv-row')].filter(e => e.offsetParent !== null).map(r => ({ name: r.querySelector('.m-dv-rn b')?.textContent.trim() ?? '', kind: r.querySelector('.m-dv-rs')?.textContent.trim() ?? '' }));
  const row = name => rows.find(r => r.name === name);
  // 雲端夥伴這一段只寫「雲端」（開頭就是），自己的機器開頭是「電腦」而且整段不含「雲端」
  const check = (names, wantCloud) => {
    for (const n of names) {
      const r = row(n);
      if (!r) return '找不到「' + n + '」那列（各自一列）：' + rows.map(x => x.name).join('／');
      const ok = wantCloud ? r.kind.startsWith('雲端') : r.kind.startsWith('電腦') && !r.kind.includes('雲端');
      if (!ok) return wantCloud ? '「' + n + '」沒標雲端：' + r.kind : '「' + n + '」是自己的機器，要寫「電腦」、不該標雲端：' + r.kind;
    }
    return '';
  };
  const bad = check(['牧陽 Aegis', '日本VM'], false) || check(['Grok 雲端', 'Claude 雲端'], true);
  if (bad) return { ok: false, why: bad };
  const pc = row('辦公室');
  if (!pc || pc.kind.includes('雲端')) return { ok: false, why: '實體電腦不該標雲端：' + (pc?.kind ?? '找不到') };
  const me = rows.find(r => r.kind.includes('運作中'));   // 本機那一列只寫「手機 · 運作中」
  if (!me) return { ok: false, why: '找不到這支手機那列' };
  if (!me.kind.startsWith('手機') || me.kind.includes('雲端')) return { ok: false, why: '這支手機要是「手機」、不標雲端：' + me.kind };
  ${OK_END_JS}`

export default {
  key: 'mcloud',
  kind: '手機設備列雲端標示檢查',
  source: probe => mcloudProbeSource(probe),
}
