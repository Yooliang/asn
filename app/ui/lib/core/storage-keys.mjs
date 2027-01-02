export const ME_DEVICE_FIELDS = Object.freeze(['deviceOrder', 'deviceShown', 'deviceRemoved', 'deviceRev', 'deviceSynced'])

export const ME_FIELDS_DESKTOP = Object.freeze(['autoAddClaude', 'autoUpdate', 'bubble', 'chatPins', 'chatPinsOwner', 'closeTo', 'dpCollapsed', 'dpMode', 'frame', 'groupDim', 'groupOrder', 'groupPicked', 'guideSize', 'me', 'mergedSize', 'notify', 'pinnedChat', 'projectOrder', 'projects', 'projectsOwner', 'rowLine', 'session', 'settingSize', 'showNowPlaying', 'skin', 'sortBy', 'splitSize', 'tabDim', 'toolbar', 'uiScale', 'winMode', ...ME_DEVICE_FIELDS].sort())
export const ME_FIELDS_MOBILE = Object.freeze(['lastChat', 'me', 'mobilePrefs', 'navTab', 'projects', 'projectsOwner', 'session', ...ME_DEVICE_FIELDS].sort())
export const ME_FIELDS_PENDING = Object.freeze(['pendingDeviceName', 'pendingDeviceNameBase'])

export const ONBOARD_FIELDS = Object.freeze(['done'])

export const LAUNCH_PREFS_FIELDS = Object.freeze(['claudeRemoteControl', 'cwdAllow', 'maxPerHourSet', 'recentCwd', 'showAdvanced'])

export const DOC_FIELDS = Object.freeze({
  'acct-prefs': ['remote_trust_own', 'remote_trust_signed', 'remote_allow_switch'],
  'agent-setup-prefs': ['remote_allow_install'],
  bridge: ['enabled', 'allow_takeover', 'allow_remote_launch', 'unaddressed_to', 'auto_resume_off', 'term_server_off', 'term_server_on', 'screen_watch_off', 'status_nudge_off', 'perm_phone_off', 'mobile_view_off', 'compact_handoff_off', 'compact_handoff_n', 'compact_handoff_quota_pct', 'sys_alert_room', 'sys_alert_file'],
  'launch-prefs': [],
  'pi-auto': ['auto', 'done'],
  'quota-widget': ['open', 'pinned', 'folded', 'corner'],
  'quota-readers': ['grok_usage', 'agy_usage', 'minimax', 'extra_claude_usage', 'extra_claude_refresh'],
  settings: ['window_name', 'old_names', 'default_title', 'link_enabled', 'link_uplink', 'link_slow_poll'],
  voice: ['tts_voice', 'tts_auto', 'stt_lang', 'stt_model'],
})
