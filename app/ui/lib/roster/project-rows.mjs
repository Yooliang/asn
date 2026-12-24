import { rawActivity } from './activity.mjs'
import { roomListRow } from './unread-group.mjs'

export const projectRoomRows = (rooms, now = Date.now()) => rooms.map(r => ({ ...roomListRow(r, r.at), activity: rawActivity('online', r.at, now) }))
