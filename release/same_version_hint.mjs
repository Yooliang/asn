const MARK = /線上已經是 (\S+?)：要重發同一版請加 --same-version/

export function sameVersionRerunHint({ stdout, stderr, platform, tag, room }) {
  if (platform === 'linux') return ''
  const m = MARK.exec(`${stdout ?? ''}\n${stderr ?? ''}`)
  const v = /^v(\d+\.\d+\.\d+)$/.exec(tag ?? '')
  if (!m || !v) return ''
  const r = /^[A-Za-z0-9_.:-]+$/.test(room ?? '') ? room : '<群組代號>'
  return `；線上已是 ${m[1]}（電腦版推主線後部署失敗，CI 已把新版推上線），不自動重發。人工處理：發版工作樹先 git checkout --detach ${tag}，再跑 node release/local_sign_publish.mjs --tag ${tag} --same-version --with-play no --room ${r}，成功後跑 node release/auto_publish.mjs --ack desktop@${v[1]}`
}
