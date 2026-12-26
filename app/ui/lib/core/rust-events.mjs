export const RUST_EVENTS = Object.freeze({
  'agent-setup': { scope: 'all', platform: 'desktop', shape: '安裝進度 JSON（phase 等）' },
  'agent-setup-remote': { scope: 'all', platform: 'desktop', shape: '{phase,text,cancellable}' },
  'asn:frame': { scope: 'all', platform: 'desktop', shape: 'bool（是否原生外框）' },
  'asn:ui-scale': { scope: 'all', platform: 'desktop', shape: '整數（介面大小百分比：100／110／125／150）' },
  'asn:open': { scope: 'all', platform: 'desktop', shape: '{cid}' },
  'asn:fpshow': { scope: 'window', platform: 'desktop', shape: '{id,until}（指紋 QR 視窗換請求）' },
  'asn:invite': { scope: 'all', platform: 'both', shape: '邀請碼字串' },
  'asn:now-playing': { scope: 'all', platform: 'desktop', shape: '字串' },
  'asn:stt-progress': { scope: 'all', platform: 'desktop', shape: '{stage,done,total}' },
  'update-progress': { scope: 'all', platform: 'desktop', shape: '{done,total}' },
  'claude-mod-status': { scope: 'all', platform: 'desktop', shape: '安裝回報物件' },
  'claude-account-auto': { scope: 'all', platform: 'desktop', shape: '物件' },
  'grok-account-auto': { scope: 'all', platform: 'desktop', shape: '物件' },
  'acct-incoming': { scope: 'all', platform: 'desktop', shape: '無（畫面收到後讀 acct_remote_pending）' },
  'auth-signed-out': { scope: 'all', platform: 'both', shape: '無' },
  'attach-cache-cleared': { scope: 'all', platform: 'both', shape: '無' },
  'relay-bell': { scope: 'all', platform: 'both', shape: '{kind, mail?, rooms?}（mail／roster 等；沒帶種類＝null；網頁的常駐連線會多帶信或群組訊息的內容，欄位同 inbox／room_read）' },
  'relay-pace': { scope: 'all', platform: 'both', shape: '{mail_ms, for_ms, pull, list_ms?}（即時連線正常時，畫面收信保底改用 mail_ms，for_ms 內沒再收到通知就自己回原節奏；mail_ms 為 null＝回原節奏，pull 為 true 時立刻補收一次；帶 list_ms 時名單、群組清單、啟動設定也改用它，設備順序與對話釘選改十分鐘，沒帶就照原節奏）' },
  'relay-presence': { scope: 'all', platform: 'desktop', shape: '{joined, by_node}（by_node：節點代號 → {夥伴編號 → 狀態碼 b 忙／i 閒／w 等回答}；joined 為 false 時 by_node 是空的，畫面退回名單值）' },
  'link-replaced': { scope: 'all', platform: 'both', shape: '{on}（這台的即時連線被另一條新連線接走，畫面給「重新連線」；連回去或重試時送 false）' },
  'term-being-viewed': { scope: 'all', platform: 'desktop', shape: '陣列 [{id,who,window,input,partnerId}]（別台正連到這台的夥伴終端；partnerId 可能是 null）' },
  'window-spool': { scope: 'all', platform: 'desktop', shape: '數字（代收區封數）' },
  'term-view-frame': { scope: 'window', platform: 'desktop', shape: 'ViewFrame{view_id,seq,text,meta}' },
  'term-view-closed': { scope: 'window', platform: 'desktop', shape: '{view_id,reason}' },
  'term-view-input-error': { scope: 'window', platform: 'desktop', shape: '{view_id,message,lost_bytes}' },
  'term-view-remote-frame': { scope: 'window', platform: 'both', shape: '{id,text,meta}' },
  'term-view-remote-end': { scope: 'window', platform: 'both', shape: '{id,text}' },
  'asn:state': { origin: 'js', scope: 'all', platform: 'desktop', shape: '名單快照 { friends, me, ui, usageAccounts, compactLimit, beingViewed, opsGoing, … }', from: 'list', to: 'chat,panel' },
  'asn:web-signed-out': { origin: 'js', scope: 'all', platform: 'both', shape: '{}（網頁版的登入被清掉：401、到期、登出）', from: 'web-host', to: 'list' },
  'asn:log': { origin: 'js', scope: 'all', platform: 'desktop', shape: '{ id, log }', from: 'list', to: 'chat' },
  'asn:room': { origin: 'js', scope: 'all', platform: 'desktop', shape: '{ id, cards, note }', from: 'list', to: 'chat' },
  'asn:avatars': { origin: 'js', scope: 'all', platform: 'desktop', shape: '節點→data URL 的物件', from: 'list', to: 'chat,panel' },
  'asn:avatar-style': { origin: 'js', scope: 'all', platform: 'desktop', shape: '頭像風格代號', from: 'list', to: 'chat,panel' },
  'asn:older': { origin: 'js', scope: 'all', platform: 'desktop', shape: '{ id, more, added, error?, toSeq? }', from: 'list', to: 'chat（一次性）' },
  'asn:mine-view': { origin: 'js', scope: 'all', platform: 'desktop', shape: '{ node, ok }', from: 'list', to: 'chat（一次性）' },
  'asn:attach-done': { origin: 'js', scope: 'all', platform: 'desktop', shape: '{ id, token, ok?, error? }', from: 'list', to: 'chat（一次性）' },
  'asn:draft': { origin: 'js', scope: 'all', platform: 'desktop', shape: '{ key, text }（那個對話打到一半的字）', from: 'list', to: 'chat' },
  'asn:panel': { origin: 'js', scope: 'all', platform: 'desktop', shape: '{ kind, key }', from: 'list', to: 'panel' },
  'asn:settings': { origin: 'js', scope: 'all', platform: 'desktop', shape: '設定快照', from: 'list', to: 'panel' },
  'asn:call': { origin: 'js', scope: 'all', platform: 'desktop', shape: '{ id, active }', from: 'chat', to: 'list' },
  'asn:cmd': { origin: 'js', scope: 'all', platform: 'desktop', shape: '{ op, … }', from: 'chat,panel', to: 'list' },
  'asn:set': { origin: 'js', scope: 'all', platform: 'desktop', shape: '{ op, value }', from: 'panel,list', to: 'list' },
  // 外觀：skin-boot.js 是 classic script（要在畫面出來前套好外觀，不能 import），直接聽 Tauri 事件，不經 hub
  'asn:skin': { origin: 'js', scope: 'all', platform: 'desktop', shape: '外觀字串', from: 'list', to: 'themes/skin-boot.js', exception: 'skin-boot' },
  'shell:push': { origin: 'shell', hook: '__asnPushEvent', args: 'json', scope: 'all', platform: 'mobile', shape: '推播事件物件（外殼送 JSON 字串，入口解開；權杖只在這裡過，不記錄）', from: 'MainActivity.kt', to: 'mobile-push.mjs' },
  'shell:call': { origin: 'shell', hook: '__asnCallEvent', args: 'json', scope: 'all', platform: 'mobile', shape: '{t,…}（perm／level／partial／result／error／tts-done／tts-error／background）', from: 'CallVoice.kt', to: 'mobile-call.mjs,mobile-dictation.mjs' },
  'shell:read': { origin: 'shell', hook: '__asnReadEvent', args: 'json', scope: 'all', platform: 'mobile', shape: '{t,…}（念出的進度與 read-voices）', from: 'ReadAloud.kt', to: 'shells/android-bridge.mjs 的 readBridge' },
  'shell:fg': { origin: 'shell', hook: '__asnFgEvent', args: 'bool', scope: 'all', platform: 'mobile', shape: 'bool（true＝回到前景）', from: 'MainActivity.kt', to: 'foreground-report.mjs,phone-voice.mjs' },
  'shell:confirm': { origin: 'shell', hook: '__asnConfirmViewer', args: 'callback', scope: 'all', platform: 'mobile', shape: '{id,result}（本人確認的結果）', from: 'ViewerConfirm.kt', to: 'shells/android-confirm.mjs' },
})

export const isJsEvent = name => RUST_EVENTS[name]?.origin === 'js'
export const isShellEvent = name => RUST_EVENTS[name]?.origin === 'shell'
export const rustEventNames = () => Object.keys(RUST_EVENTS).filter(k => !isJsEvent(k) && !isShellEvent(k))
export const jsEventNames = () => Object.keys(RUST_EVENTS).filter(isJsEvent)
export const shellEventNames = () => Object.keys(RUST_EVENTS).filter(isShellEvent)

export const HUB_MIGRATED = Object.freeze(['agent-setup', 'agent-setup-remote', 'asn:frame', 'asn:ui-scale', 'asn:open', 'update-progress','asn:stt-progress', 'claude-mod-status', 'claude-account-auto', 'grok-account-auto', 'acct-incoming', 'auth-signed-out', 'attach-cache-cleared', 'asn:invite', 'asn:now-playing', 'term-being-viewed', 'relay-bell', 'relay-pace', 'relay-presence', 'link-replaced', 'window-spool', 'term-view-frame', 'term-view-closed', 'term-view-input-error', 'term-view-remote-frame', 'term-view-remote-end', 'asn:fpshow', 'asn:state', 'asn:log', 'asn:room', 'asn:avatars', 'asn:avatar-style','asn:older', 'asn:attach-done', 'asn:draft', 'asn:mine-view', 'asn:panel', 'asn:settings', 'asn:call', 'asn:cmd', 'asn:set', 'asn:web-signed-out'])
