const MARK = /線上已經是 (\S+?)：要重發同一版請加 --same-version/

export function sameVersionRerunHint({ stdout, stderr, platform, tag }) {
  if (platform === 'linux') return ''
  const m = MARK.exec(`${stdout ?? ''}\n${stderr ?? ''}`)
  if (!m || !/^v?\d+\.\d+\.\d+/.test(tag ?? '')) return ''
  return `；線上已是 ${m[1]}（電腦版推主線後部署失敗，CI 已把新版推上線），不自動重發。人工處理：發版工作樹先 git checkout --detach ${tag}，再跑 node release/local_sign_publish.mjs --tag ${tag} --same-version --with-play no，成功後 --ack`
}
