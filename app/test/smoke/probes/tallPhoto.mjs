const source = () => `(async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const cv = document.createElement('canvas'); cv.width = 890; cv.height = 2179;
  const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 890, 2179);
  g.fillStyle = '#2b6cb0'; g.fillRect(0, 0, 890, 64); g.fillStyle = '#fff'; g.font = '16px sans-serif'; g.fillText('長圖最上面', 20, 40);
  g.fillStyle = '#222'; g.font = '12px sans-serif';
  for (let i = 0, y = 100; y < 2150; i++, y += 26) g.fillText('第 ' + (i + 1) + ' 列　字級 12 像素：正在替你的夥伴安裝工具，大約還要兩分鐘；可以先離開這一頁，好了會通知你。', 20, y);
  let btn = null;
  for (let i = 0; i < 60 && !btn; i++) { btn = [...document.querySelectorAll('.chatpane button.photo')].find(e => e.getClientRects().length); if (!btn) await sleep(100) }
  if (!btn) return { ok: false, why: '對話裡找不到照片' };
  btn.scrollIntoView({ block: 'center' }); await sleep(150); btn.click();
  const pv = () => document.querySelector('.photo-viewer img.pv-img');
  for (let i = 0; i < 40 && !(pv() && pv().complete && pv().naturalWidth); i++) await sleep(100);
  if (!pv()) return { ok: false, why: '沒有打開大圖' };
  await sleep(600);
  pv().src = cv.toDataURL('image/png'); await pv().decode(); await sleep(400);
  const body = pv().parentElement, cs = getComputedStyle(body), box = body.getBoundingClientRect();
  const room = box.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  const r = pv().getBoundingClientRect();
  if (Math.abs(r.width - Math.min(room, 890)) > 3) return { ok: false, why: '長圖沒有放到寬度合適：圖寬 ' + Math.round(r.width) + '，可用 ' + Math.round(room) };
  if (Math.abs(r.top - box.top) > 12) return { ok: false, why: '長圖沒有停在最上面：圖頂 ' + Math.round(r.top) + '，框頂 ' + Math.round(box.top) };
  pv().dispatchEvent(new WheelEvent('wheel', { deltaY: 300, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, bubbles: true, cancelable: true }));
  await sleep(200);
  const after = pv().getBoundingClientRect();
  const want = Math.min(300, r.height - box.height);
  if (!(want > 20)) return { ok: false, why: '這張圖在這個寬度沒有可往下看的部分，量不到：圖高 ' + Math.round(r.height) + '，框高 ' + Math.round(box.height) };
  if (Math.abs(r.top - after.top - want) > 3 || Math.abs(after.width - r.width) > 1) return { ok: false, why: '滾輪沒有往下看：圖頂 ' + Math.round(r.top) + ' → ' + Math.round(after.top) + '，寬 ' + Math.round(r.width) + ' → ' + Math.round(after.width) };
  pv().dispatchEvent(new WheelEvent('wheel', { deltaY: -300, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, bubbles: true, cancelable: true }));
  await sleep(200);
  return { ok: true, why: '圖寬 ' + Math.round(r.width) + '／可用 ' + Math.round(room) + '，圖頂 ' + Math.round(r.top) + '，滾輪往下 300 有到位' };
})()`

export default {
  key: 'tallPhoto',
  kind: '長圖看圖檢查',
  source,
  scenarios: [
    { name: 'list-tall-photo', page: 'pages/list/list.html', width: 900, height: 640, state: { signedIn: true, bar: 'offline', photoMsg: true }, ready: '#app.win .actionbar', probe: { tallPhoto: true }, shot: 'list-tall-photo.png' },
    { name: 'm-tall-photo', page: 'pages/m/m.html', width: 412, height: 915, state: { signedIn: true, mbar: 'offline', photoMsg: true }, ready: '#app.m .m-chat .chatpane', probe: { tallPhoto: true }, shot: 'm-tall-photo.png' },
  ],
}
