const PUSHED = /【發版中止】v\d+\.\d+\.\d+：[\s\S]*?。已完成：(?:[^\n]*、)?\d+ 網站檔推主線(?:、|$)/m

export function sameVersionRerunHint({ stdout, stderr, platform, tag, room }) {
  if (platform === 'linux') return ''
  const v = /^v(\d+\.\d+\.\d+)$/.exec(tag ?? '')
  if (!v || !PUSHED.test(`${stdout ?? ''}\n${stderr ?? ''}`)) return ''
  const r = /^[A-Za-z0-9_.:-]+$/.test(room ?? '') ? room : '<群組代號>'
  return `；網站檔已推進主線（線上已是或即將是 ${v[1]}），不自動重發。人工處理：發版工作樹先 git checkout --detach ${tag}，再跑 node release/local_sign_publish.mjs --tag ${tag} --same-version --with-play no --room ${r}，成功後跑 node release/auto_publish.mjs --ack desktop@${v[1]}`
}
