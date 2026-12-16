export const RELEASE_LINE_ENABLED = false
export const LINE_PREFIX = 'release/'

export const TAG_VERSION_RE = /^(?:android-|linux-)?v([0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4})$/

export const lineRefOfTag = tag => {
  const m = TAG_VERSION_RE.exec(String(tag ?? ''))
  return m ? `origin/${LINE_PREFIX}${m[1]}` : null
}

export const acceptedRefsOfTag = (tag, enabled = RELEASE_LINE_ENABLED) => {
  const line = enabled ? lineRefOfTag(tag) : null
  return line ? ['origin/main', line] : ['origin/main']
}

const normalize = r => (r !== null && typeof r === 'object' ? { ok: r.ok === true, detail: r.detail } : { ok: r === true })

export const checkTagRefs = (tag, probe, enabled = RELEASE_LINE_ENABLED) => {
  const tried = []
  for (const ref of acceptedRefsOfTag(tag, enabled)) {
    let r
    try { r = normalize(probe(ref)) } catch (e) { r = { ok: false, detail: `出錯：${String(e?.message ?? e).slice(0, 200)}` } }
    tried.push({ ref, ok: r.ok, detail: r.detail ?? '不是祖先' })
    if (r.ok) return { ok: true, tried }
  }
  return { ok: false, tried }
}

export const LINE_FETCH_ARGS = ['fetch', 'origin', `+refs/heads/${LINE_PREFIX}*:refs/remotes/origin/${LINE_PREFIX}*`, '--quiet']

export const baseRefOfTag = (tag, probe, enabled = RELEASE_LINE_ENABLED) => {
  const line = enabled ? lineRefOfTag(tag) : null
  if (!line) return 'origin/main'
  try { return normalize(probe(line)).ok ? line : 'origin/main' } catch { return 'origin/main' }
}

export const describeTried = tried => tried.map(t => `${t.ref}：${t.detail}`).join('；')

export const tagOnAcceptedRef = (tag, isAncestorOf, enabled = RELEASE_LINE_ENABLED) => checkTagRefs(tag, isAncestorOf, enabled).ok

export const gitAncestorProbe = (git, sha) => ref => {
  try { git(['merge-base', '--is-ancestor', sha, ref]); return { ok: true } } catch (e) {
    return { ok: false, detail: e?.status === 1 ? '不是祖先' : `查不到或 git 出錯（${String(e?.status ?? e?.message ?? '').slice(0, 100)}）` }
  }
}

export const notOnRefsMessage = (tag, tried) => tried.length === 1
  ? `標籤 ${tag} 的 commit 不是 ${tried[0].ref} 的祖先（標籤只能打在 main）`
  : `標籤 ${tag} 的 commit 不在接受的線上：${describeTried(tried)}`

export const spawnAncestorProbe = (git, sha) => ref => {
  const a = git(['merge-base', '--is-ancestor', sha, ref])
  return { ok: a.status === 0, detail: `結束碼 ${a.status}，${String(a.stderr).trim().slice(0, 200)}` }
}

export const notOnRefsDetail = (tag, sha, tried) => tried.length === 1
  ? `標籤 ${tag} 的提交 ${sha.slice(0, 8)} 不是 ${tried[0].ref} 的祖先（${tried[0].detail}），不切換工作樹`
  : `標籤 ${tag} 的提交 ${sha.slice(0, 8)} 不在接受的線上（${describeTried(tried)}），不切換工作樹`
export const lineTitleOf = version => `release: ${version}（發版線，不合併）`
