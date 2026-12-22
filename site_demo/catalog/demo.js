import { DEMO } from './screens.js'

const query = new URLSearchParams(location.search)
const keep = Object.fromEntries(['skin', 'scenario'].map(key => [key, query.get(key)]).filter(([, value]) => value))
location.replace(`${DEMO.url}?${new URLSearchParams({ ...keep, frame: '0' })}`)
