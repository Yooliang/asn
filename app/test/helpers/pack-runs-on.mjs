export const PACK_VAR = 'PACK_RUNS_ON'
const EVT = ['github', 'event_name'].join('.')
export const packRunsOn = label => `\${{ (${EVT} == 'pull_request' && startsWith(github.head_ref, 'pack/') && !github.event.pull_request.head.repo.fork && fromJSON(vars.${PACK_VAR} || '"${label}"')) || fromJSON('"${label}"') }}`
