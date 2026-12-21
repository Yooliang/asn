import { setHost } from '../core/host.mjs'
import { createWebHost } from './web-host.mjs'

setHost(createWebHost())
