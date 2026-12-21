import { DEMO } from './screens.js'

const skin = new URLSearchParams(location.search).get('skin')
location.replace(`${DEMO.url}?${new URLSearchParams({ ...(skin && { skin }), frame: '0' })}`)
