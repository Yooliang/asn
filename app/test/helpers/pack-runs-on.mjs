export const PACK_VAR = 'PACK_RUNS_ON'
export const packRunsOn = label => `\${{ (github.event_name == 'pull_request' && startsWith(github.head_ref, 'pack/') && !github.event.pull_request.head.repo.fork && fromJSON(vars.${PACK_VAR} || '"${label}"')) || fromJSON('"${label}"') }}`
