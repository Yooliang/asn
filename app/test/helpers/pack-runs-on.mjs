export const PACK_VAR = 'PACK_RUNS_ON'
const REPO_NAME = ['github.event.pull_request.head.repo', 'full_name'].join('.')
const EVT = ['github', 'event_name'].join('.')
export const SAME_REPO = ` && ${REPO_NAME} == github.repository`
export const PACK_COND = `((${EVT} == 'pull_request' && (startsWith(github.head_ref, 'pack/') || startsWith(github.head_ref, 'release/')) && ${REPO_NAME} == github.repository) || (${EVT} == 'push' && github.ref == 'refs/heads/main'))`
export const packRunsOn = label => `\${{ ${PACK_COND} && fromJSON(vars.${PACK_VAR} || '"${label}"') || fromJSON('"${label}"') }}`
export const PACK_LONG_VAR = 'PACK_RUNS_ON_LONG'
export const packRunsOnLong = label => packRunsOn(label).replace(`fromJSON(vars.${PACK_VAR} || `, `fromJSON(vars.${PACK_VAR} && vars.${PACK_LONG_VAR} || vars.${PACK_VAR} || `)
