export const RETRY_SAFE_ACTIONS = Object.freeze([
  "whoami",
  "list",
  "avatar",
  "partner_avatar",
  "tts_voices",
  "inbox",
  "inbox_peek",
  "resume",
  "ack",
  "sent_status",
  "chat_history",
  "read_sync",
  "room_list",
  "room_pin_get",
  "group_confirm_list",
  "group_note_list",
  "group_card_empty_list",
  "group_card_find",
  "partner_ops",
  "launchers",
  "acct_switch_status",
  "term_req_list",
  "web_sessions_list",
  "attach_url",
  "attach_commit",
])
export const RETRY_UNLESS = Object.freeze({
  resume: ["presence","roster_names"],
})
export const RETRY_KEY_OF = Object.freeze({
  send: "client_id",
  room_post: "client_id",
  room_read: "since",
})
export const MUST_HAVE = Object.freeze({
  send: ["id","string"],
  room_post: ["seq","count"],
  list: ["members","list"],
  room_list: ["rooms","list"],
  room_read: ["messages","list"],
  inbox: ["messages","list"],
  inbox_peek: ["messages","list"],
})
