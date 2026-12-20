import { sorted, permsOf, needsOf, stepsOf, isMap, hasKeyDeep, envNameOf, secretsOf, textOf, orderProblems } from './workflow-model.mjs'

const T = textOf

export const PUBLISH_JOB = 'desktop-publish'
export const SITE_PUBLISH_JOB = 'site-publish'
export const SITE_ENV = 'site-publish'
export const SITE_APP_KEY = 'ASN_SITE_PUBLISH_APP_KEY'
export const SITE_APP_VAR = 'ASN_SITE_PUBLISH_CLIENT_ID'
export const SITE_APP_USES = 'actions/create-github-app-token@acaece7d8da19e4b5d04e168913c70a76932682e'
export const SITE_APP_WITH = { 'client-id': '${{ vars.ASN_SITE_PUBLISH_CLIENT_ID }}', 'private-key': '${{ secrets.ASN_SITE_PUBLISH_APP_KEY }}', owner: '${{ github.repository_owner }}', repositories: '${{ github.event.repository.name }}', 'permission-contents': 'write' }
const PUBLISH_IF = "if: vars.ASN_CI_PUBLISH == 'true'"
const GH_TOKEN_OK = st => isMap(st.env) && /^\$\{\{\s*github\.token\s*\}\}$/.test(String(st.env.GH_TOKEN))

const publishCommon = (name, j, perms, permsText, opts = {}) => {
  const bad = []
  if (j.if !== PUBLISH_IF.slice(4)) bad.push(name + ' 要有 ' + PUBLISH_IF + '（休眠開關），現在是 [' + (j.if === undefined ? '' : 'if: ' + j.if) + ']')
  if (sorted(permsOf(j) ?? {}) !== perms) bad.push(name + ' 的權限只能是 ' + permsText)
  if (!opts.site && hasKeyDeep(j, 'environment')) bad.push(name + ' 不准掛 environment')
  if (!opts.site && (secretsOf(j).length || /secrets\s*:/.test(T(j)))) bad.push(name + ' 不准用 secrets（只用 github.token）')
  if (j.env !== undefined) bad.push(name + ' 不准在 job 層放 env（token 只放在需要的那一步）')
  return bad
}

export const checkPublish = jobs => {
  const pj = jobs[PUBLISH_JOB]
  if (pj === undefined) return []
  const t = T(pj)
  const bad = publishCommon('desktop-publish', pj, 'contents: write', 'contents: write')
  if (needsOf(pj).join() !== 'desktop-sign') bad.push('desktop-publish 的 needs 要剛好是 desktop-sign，現在是 [' + needsOf(pj).join(', ') + ']')
  if (!/persist-credentials:\s*false/.test(t)) bad.push('desktop-publish 的 checkout 要 persist-credentials: false')
  if (/\bgit\s+push\b/.test(t)) bad.push('desktop-publish 不准 git push（推 main 是 ②-3 的事）')
  if (/\bworkflow\s+run\b|gh\s+workflow\b|site-deploy|firebase|workflow_dispatch/.test(t)) bad.push('desktop-publish 不准觸發 workflow／部署官網（workflow run、site-deploy、firebase）')
  const tokenSteps = stepsOf(pj).filter(st => /github\.token/.test(T(st)))
  if (tokenSteps.length < 1 || tokenSteps.some(st => !GH_TOKEN_OK(st))) bad.push('github.token 只能以 GH_TOKEN 放在步驟的 env: 底下，且至少用一次')
  bad.push(...orderProblems('desktop-publish', t, ['actions/checkout@', 'name: asn-installer-signed', 'sha256sum -c SHA256SUMS.txt', 'release/ci_site_files.mjs', 'release/github_release.mjs', 'name: asn-site-files']))
  if (!/--target\s+"\$TARGET"/.test(t) || !/^TARGET:\s*\$\{\{\s*github\.sha\s*\}\}\s*$/m.test(t)) bad.push('建 Release 的 target 要用觸發的 commit（TARGET: github.sha、--target "$TARGET"）')
  return bad
}

export const checkSitePublish = jobs => {
  const sj = jobs[SITE_PUBLISH_JOB]
  if (sj === undefined) return []
  const t = T(sj)
  const bad = publishCommon('site-publish', sj, 'actions: write, contents: read', 'contents: read 與 actions: write', { site: true })
  if (needsOf(sj).join() !== 'desktop-publish') bad.push('site-publish 的 needs 要剛好是 desktop-publish，現在是 [' + needsOf(sj).join(', ') + ']')
  const co = stepsOf(sj).find(st => /actions\/checkout@/.test(st.uses ?? '')) ?? {}
  if (!(isMap(co.with) && co.with['persist-credentials'] === 'false')) bad.push('site-publish 的 checkout 要 persist-credentials: false')
  if (!(isMap(co.with) && co.with.ref === 'main')) bad.push('site-publish 的 checkout 要 ref: main')
  for (const m of t.matchAll(/\bgit\s+push\b[^\n]*/g)) if (!/^git\s+push\s+origin\s+HEAD:main\s*$/.test(m[0].trim())) bad.push('site-publish 只准 git push origin HEAD:main：' + m[0].trim().slice(0, 60))
  if (/--force\b|--force-with-lease|(?:^|\s)-f(?:\s|$)|--tags\b|refs\/tags|\+HEAD|\bgit\s+tag\b/m.test(t)) bad.push('site-publish 不准強推（--force／-f）、不准推標籤')
  const runs = [...t.matchAll(/\bworkflow\s+run\b[^\n]*/g)].map(m => m[0].trim())
  if (runs.length < 1) bad.push('site-publish 要用 gh workflow run site-deploy.yml --ref main 觸發官網部署')
  for (const r of runs) if (r !== 'workflow run site-deploy.yml --ref main') bad.push('site-publish 只准觸發 site-deploy.yml（--ref main）：' + r.slice(0, 60))
  if (/gh\s+workflow\s+(?!run\b)|workflow_dispatch|firebase/.test(t)) bad.push('site-publish 不准做 workflow run 以外的 workflow 操作或直接部署')
  if (!(t.split('\n').filter(l => /^environment\s*:/.test(l)).join('|') === 'environment: ' + SITE_ENV && envNameOf(sj) === SITE_ENV)) bad.push('site-publish 要剛好有 environment: ' + SITE_ENV)
  const steps = stepsOf(sj)
  const appSteps = steps.filter(st => /create-github-app-token/.test(T(st)))
  if (appSteps.length !== 1) bad.push('site-publish 要剛好 1 個 create-github-app-token 步驟，現在是 ' + appSteps.length + ' 個')
  const secretSteps = steps.filter(st => /secrets\./.test(T(st)))
  if (secretSteps.length !== 1 || secretSteps[0] !== appSteps[0]) bad.push('site-publish 含 secrets 的步驟要剛好 1 個，而且是產短效 token 那一步，現在是 ' + secretSteps.length + ' 個')
  if (secretsOf(sj).join() !== SITE_APP_KEY) bad.push('site-publish 用到的 secrets 要剛好是 ' + SITE_APP_KEY + '，現在是 [' + secretsOf(sj).join(', ') + ']')
  const varNames = [...new Set([...t.matchAll(/\bvars\.([A-Za-z0-9_]+)/g)].map(m => m[1]))].sort().join()
  if (varNames !== ['ASN_CI_PUBLISH', SITE_APP_VAR].sort().join()) bad.push('site-publish 用到的 vars 要剛好是 ASN_CI_PUBLISH、' + SITE_APP_VAR + '，現在是 [' + varNames + ']')
  const app = appSteps[0]
  if (app !== undefined) {
    if (app.id !== 'app') bad.push('site-publish 的產短效 token 步驟要 id: app')
    if (app.uses !== SITE_APP_USES) bad.push('site-publish 的 create-github-app-token 要釘完整 commit SHA：' + SITE_APP_USES)
    const wk = o => JSON.stringify(Object.entries(isMap(o) ? o : {}).sort(([a], [b]) => (a < b ? -1 : 1)))
    if (wk(app.with) !== wk(SITE_APP_WITH)) bad.push('site-publish 的 create-github-app-token 的 with: 要剛好是 client-id、private-key、owner、repositories（限本 repo）、permission-contents: write')
    for (const k of Object.keys(app)) if (!['name', 'id', 'uses', 'with'].includes(k)) bad.push('site-publish 的產短效 token 步驟不准有 ' + k + '（不放 env、run、if）')
  }
  const pushStep = steps.find(st => typeof st.run === 'string' && st.run.includes('release/ci_site_push.mjs'))
  const trigStep = steps.find(st => typeof st.run === 'string' && /\bworkflow\s+run\b/.test(st.run))
  if (!(pushStep && isMap(pushStep.env) && /^\$\{\{\s*steps\.app\.outputs\.token\s*\}\}$/.test(String(pushStep.env.GH_TOKEN)))) bad.push('site-publish 的推送步驟 GH_TOKEN 要是 steps.app.outputs.token')
  if (!(trigStep && GH_TOKEN_OK(trigStep))) bad.push('site-publish 的觸發步驟 GH_TOKEN 要是 github.token')
  if ([...t.matchAll(/steps\.app\.outputs\.token/g)].length !== 1) bad.push('site-publish 的短效 token 只准傳給推送那一步，且只傳一次')
  if ([...t.matchAll(/github\.token/g)].length !== 1) bad.push('site-publish 的 github.token 只准用在觸發步驟，且只用一次')
  for (const [id, j] of Object.entries(jobs)) if (id !== SITE_PUBLISH_JOB && /create-github-app-token|ASN_SITE_PUBLISH|steps\.app\.outputs/.test(T(j))) bad.push(id + ' 不准碰 site-publish 的 App token、secret 或 variable')
  bad.push(...orderProblems('site-publish', t, ['actions/checkout@', 'name: asn-site-files', 'actions/create-github-app-token@', 'release/ci_site_push.mjs', 'workflow run site-deploy.yml']))
  if (/site_official\/public|latest\.json/.test(t.replace(/release\/ci_site_push\.mjs/g, ''))) bad.push('site-publish 的 workflow 只呼叫腳本，不自己動網站檔')
  return bad
}
