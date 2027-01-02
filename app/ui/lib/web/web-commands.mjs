import { pinAnswer } from './web-pin.mjs'
import { isPartnerId } from '../partner-id.mjs'
import { CONNECT_FAILED } from '../notice/plain-errors.mjs'
import { bad, nodeOf, idList, object, sendBody, historyBody, readSyncBody, roomReadQuery, roomPostBody, ACK_MAX, STATUS_MAX } from './web-requests.mjs'
import { acctCancelBody, acctListBody, acctStatusBody, acctSwitchBody, launchBody, launchCancelBody, launchersBody, partnerArchiveBody, partnerNoteQuery, partnerOpBody, partnerOpsBody, partnerUsageSinceBody, phoneLikeError } from './web-remote-ops.mjs'

const partnerOf = partner => { if (!isPartnerId(partner)) throw bad(`夥伴編號格式不對：${partner}`); return partner }

export const WEB_NAME_TEXT = Object.freeze({ readFailed: '讀不到帳號名稱，請稍後再試。', saveFailed: '名字沒有存成功，請稍後再試。' })
export const WEB_READ_TEXT = Object.freeze({ otherAccountAuto: '這項設定暫時讀不到，請稍後再試' })

const plainNameError = text => e => {
  if (e?.code || e?.status === 429 || String(e?.message ?? '').startsWith(CONNECT_FAILED)) return null
  throw Object.assign(new Error(text), { cause: e })
}

export const WEB_LOCAL_COMMANDS = Object.freeze(['open_link', 'store_load', 'store_save', 'settings_patch', 'startup_info', 'auth_status', 'auth_login', 'auth_logout', 'web_pin_save', 'web_pin_open', 'web_pin_forgot', 'voice_cfg_get', 'voice_cfg_set', 'update_feed', 'update_check', 'update_install', 'invite_pending', 'term_view_remote_available', 'term_view_remote_start', 'term_view_remote_input', 'term_view_remote_set', 'term_view_remote_stop'])
export const WEB_CUSTOM_COMMANDS = Object.freeze(['relay_group', 'relay_pair', 'relay_send_attachment', 'relay_attachment_fetch', 'relay_attachment_save', 'tts_speak', 'site_releases'])

export const WEB_BACKEND_COMMANDS = Object.freeze({
  relay_list: { action: 'list' },
  relay_inbox: { action: 'inbox' },
  relay_ack: { action: 'ack', body: ({ ids }) => ({ ids: idList(ids, ACK_MAX, `一次最多確認 ${ACK_MAX} 封信`) }) },
  relay_send: { action: 'send', body: sendBody },
  relay_chat_history: { action: 'chat_history', body: historyBody },
  relay_sent_status: { action: 'sent_status', body: ({ ids }) => ({ ids: idList(ids, STATUS_MAX) }) },
  relay_read_sync: { action: 'read_sync', body: readSyncBody },
  relay_avatar: { action: 'avatar', query: ({ node }) => ({ node: nodeOf(node) }) },
  relay_partner_avatar: { action: 'partner_avatar', query: ({ partner }) => ({ partner: partnerOf(partner) }) },
  partner_doing_watch: { action: 'doing_watch', body: ({ node, partnerId, fresh }) => ({ node: nodeOf(node), partner: partnerOf(partnerId), fresh: fresh === true }) },
  relay_rooms: { action: 'room_list' },
  relay_room_read: { action: 'room_read', query: roomReadQuery },
  relay_room_post: { action: 'room_post', body: roomPostBody },
  auth_device_prefs_get: { action: 'account_device_prefs', body: () => ({}), reshape: v => ({ prefs: v?.prefs ?? null }) },
  auth_device_prefs_set: { action: 'account_device_prefs', body: ({ prefs }) => ({ prefs: object(prefs, '設備設定') }), reshape: v => ({ prefs: v?.prefs ?? null, stale: v?.stale === true }) },
  auth_chat_pins_get: { action: 'account_chat_pins', body: () => ({}), reshape: v => ({ pins: v?.pins ?? null, owner: v?.owner ?? null }) },
  auth_chat_pins_set: { action: 'account_chat_pins', body: ({ pins }) => ({ pins: object(pins, '釘選設定') }), reshape: v => ({ pins: v?.pins ?? null, stale: v?.stale === true, rate_limited: false }), onError: e => (e?.backendCode === 'rate_limited' ? { pins: null, stale: false, rate_limited: true } : null) },
  auth_projects_get: { action: 'account_projects', body: ({ have }) => (Number.isSafeInteger(have) && have > 0 ? { have } : {}), reshape: v => ({ projects: v?.projects ?? null, owner: v?.owner ?? null, same: v?.same === true }) },
  auth_projects_set: { action: 'account_projects', body: ({ projects }) => ({ projects: object(projects, '專案設定') }), reshape: v => ({ projects: v?.projects ?? null, stale: v?.stale === true, rate_limited: false, too_large: false }), onError: e => (['rate_limited', 'too_large'].includes(e?.backendCode) ? { projects: null, stale: false, rate_limited: e.backendCode === 'rate_limited', too_large: e.backendCode === 'too_large' } : null) },
  relay_device_web_sessions: { action: 'web_sessions_list' },
  relay_device_web_logout: { action: 'web_logout_node', body: ({ node }) => ({ node: nodeOf(node) }) },
  relay_device_web_logout_all: { action: 'web_logout_all', body: () => ({}) },
  relay_device_web_pin_set: { action: 'web_pin_set', body: ({ pin, old, client_id }) => ({ pin, old, ...(client_id ? { client_id } : {}) }), onError: pinAnswer },
  auth_account_info: { action: 'account_name', body: () => ({ fill_default: false }), reshape: v => ({ owner_name: typeof v?.name === 'string' ? v.name : '' }), onError: plainNameError(WEB_NAME_TEXT.readFailed) },
  auth_account_name_set: { action: 'account_name', body: ({ name }) => { if (typeof name !== 'string') throw bad('帳號名稱格式不對'); return { name } }, reshape: v => v?.name ?? '', onError: plainNameError(WEB_NAME_TEXT.saveFailed) },
  auth_other_account_auto_get: { action: 'account_settings', body: () => ({}), reshape: v => { if (typeof v?.other_account_auto !== 'boolean') throw new Error(WEB_READ_TEXT.otherAccountAuto); return v.other_account_auto } },
  auth_web_idle_get: { action: 'account_settings', body: () => ({}), reshape: v => v?.web_idle_minutes ?? null },
  auth_account_security_get: { action: 'account_settings', body: () => ({}), reshape: v => v?.security ?? null },
  tts_voices: { action: 'tts_voices' },
  android_launchers: { action: 'launchers', body: launchersBody, onError: phoneLikeError('launchers') },
  android_launch: { action: 'launch', body: launchBody, onError: phoneLikeError('launch') },
  android_launch_cancel: { action: 'launch_cancel', body: launchCancelBody, onError: phoneLikeError('launch_cancel') },
  android_partner_op: { action: 'partner_op', body: partnerOpBody, onError: phoneLikeError('partner_op') },
  android_partner_ops: { action: 'partner_ops', body: partnerOpsBody, onError: phoneLikeError('partner_ops') },
  android_partner_archive: { action: 'partner_archive', body: partnerArchiveBody, onError: phoneLikeError('partner_archive') },
  android_partner_usage_since: { action: 'partner_usage_since', body: partnerUsageSinceBody, onError: phoneLikeError('partner_usage_since') },
  android_partner_note: { action: 'partner_note', query: partnerNoteQuery, onError: phoneLikeError('partner_note') },
  android_acct_list: { action: 'acct_list', body: acctListBody, onError: phoneLikeError('acct_list') },
  android_acct_switch: { action: 'acct_switch', body: acctSwitchBody, onError: phoneLikeError('acct_switch') },
  android_acct_status: { action: 'acct_switch_status', body: acctStatusBody, onError: phoneLikeError('acct_switch_status') },
  android_acct_cancel: { action: 'acct_switch_cancel', body: acctCancelBody, onError: phoneLikeError('acct_switch_cancel') },
})

export const WEB_SUPPORTED_COMMANDS = Object.freeze([...WEB_LOCAL_COMMANDS, ...Object.keys(WEB_BACKEND_COMMANDS), ...WEB_CUSTOM_COMMANDS])

export const WEB_UNSUPPORTED_COMMANDS = Object.freeze([
  'accounts_ledger_read', 'accounts_ledger_save', 'acct_remote_allow_get', 'acct_remote_apply', 'acct_remote_decline', 'acct_remote_pending', 'acct_remote_report', 'ads_fetch', 'agent_models',
  'agent_setup_cancel', 'agent_setup_plan', 'agent_setup_remote_allow_get', 'agent_setup_remote_allow_set', 'agent_setup_start', 'ai_cli_detect', 'ai_cli_install',
  'ai_cli_login', 'ai_cli_status', 'android_acct_roster', 'android_known_answer',
  'android_known_challenge', 'android_known_confirm', 'android_known_forget', 'android_known_list', 'android_known_restore', 'android_known_token',
  'android_push_register',
  'android_push_unregister', 'android_term_req_decide', 'android_term_req_list', 'askpass_answer', 'askpass_info',
  'auth_account_security_set', 'auth_bind', 'auth_cancel', 'auth_locked', 'auth_notice_prefs_get',
  'auth_notice_prefs_set', 'auth_other_account_auto_set', 'auth_unlock', 'auth_web_idle_set', 'auto_resume_status', 'autostart_blocked',
  'autostart_get', 'autostart_note', 'autostart_set', 'autostart_supported', 'bridge_fill_keyless', 'bridge_remove_keyless', 'bridge_retry_partner_sync', 'bridge_retry_roster',
  'bridge_retry_sys_alert', 'bridge_retry_term_fetch', 'bridge_set_auto_resume', 'bridge_set_compact_handoff',
  'bridge_set_screen_watch', 'bridge_set_status_nudge', 'bridge_set_term_server', 'bridge_set_unaddressed_to', 'bridge_status', 'bridge_takeover', 'capture_ui_ready',
  'chat_visible', 'claude_account_current', 'claude_account_delete', 'claude_account_save', 'claude_account_switch', 'claude_account_undo', 'claude_accounts_list',
  'claude_login_failed', 'claude_mod_check', 'claude_mod_report', 'claude_quota_state', 'claude_takeover_query', 'claude_takeover_run', 'close_chats', 'close_panels',
  'cloud_agent_approve', 'cloud_agent_claim', 'cloud_agent_create', 'cloud_agent_list', 'cloud_agent_peek', 'cloud_agent_rename', 'cloud_agent_revoke', 'cloud_channel_invite',
  'cloud_channel_list', 'codex_account_current', 'codex_account_switch', 'codex_accounts_list', 'compact_handoff_request', 'device_known_answer', 'device_known_challenge', 'device_known_forget', 'device_known_list',
  'device_known_login_ok', 'device_known_restore', 'device_name_align', 'device_own_fingerprint', 'device_own_fingerprint_qr', 'exportFile', 'exportedStillThere',
  'fp_show_cancel', 'frame_native', 'grok_account_switch', 'grok_accounts_list', 'guard_get', 'guard_resume', 'guard_set', 'invite_peek',
  'keepAwake', 'last_login_set_avatar', 'launch_cwd_add', 'launch_cwd_browse', 'launch_cwd_candidates', 'launch_cwd_remove', 'launch_prefs_get', 'launch_prefs_set', 'ledger_screen_land', 'ledger_screen_leave', 'ledger_screen_read', 'ledger_screen_take', 'link_replaced', 'link_retry', 'local_windows', 'logout_partners',
  'minimax_account_name', 'minimax_account_switch', 'minimax_accounts_list', 'log_report_preview', 'log_report_send', 'main_layout', 'main_visible', 'missed_models', 'window_watched', 'model_switch_query', 'model_switch_run', 'openDownloads', 'open_chat', 'open_machine_log_dir',
  'open_panel', 'open_ui_log', 'open_url', 'open_windows', 'partner_ask_choose', 'partner_ask_offer', 'partner_commands_local', 'partner_doing', 'partner_launch_local', 'partner_notices', 'partner_notices_active',
  'partner_repo', 'perm_req_decide', 'perm_req_list', 'perm_req_reply', 'pi_models', 'pi_providers', 'pi_setup_install', 'pi_setup_remove', 'pi_setup_status',
  'deepseek_balance_get', 'deepseek_balance_read', 'deepseek_key_save', 'deepseek_key_remove', 'quit_app', 'quota_minimax_add', 'quota_minimax_remove', 'quota_readers_get', 'quota_readers_set', 'quota_share_create', 'quota_share_revoke', 'quota_widget_drag', 'quota_widget_fit', 'quota_widget_fold', 'quota_widget_pin', 'quota_widget_prefs', 'quota_widget_view', 'relaunch', 'relay_attachment_open', 'relay_attachment_reveal', 'relay_attachment_saved_record', 'relay_attachment_saved_state', 'relay_device_replace', 'relay_device_replace_candidates', 'relay_device_replace_dismiss', 
  'relay_launch', 'relay_launch_cancel', 'relay_launchers', 'relay_log_paths', 'relay_partner_archive', 'relay_partner_note', 'relay_partner_op',
  'relay_partner_ops', 'relay_partner_usage_since', 'relay_set_avatar',
  'secret_req_pending', 'secret_req_reply', 'self_window_default', 'self_window_register', 'set_close_to_tray', 'set_foreground', 'set_frame', 'set_now_playing',
  'set_presence', 'set_tray_unread', 'setup_device_cancel', 'setup_device_fetch', 'setup_device_request', 'setup_node_key_fetch', 'setup_node_pair_clear',
  'setup_node_state', 'setup_progress_snapshot', 'setup_remote_request', 'setup_remote_status', 'shake', 'shareFile', 'shot_begin', 'shot_cancel', 'shot_focus',
  'shot_frontend_log', 'shot_image', 'shot_pick', 'shot_ready', 'shot_supported', 'show_main', 'show_toast', 'stt_cancel',
  'stt_install', 'stt_status', 'stt_transcribe', 'ui_scale_apply', 'ui_scale_set', 'ui_scale_step', 'subagents_query', 'take_shot', 'task_manager_list', 'task_manager_restart_asn', 'task_manager_restart_mux',
  'takeOpenPage', 'tasks_query', 'term_adopt', 'term_adopt_candidates', 'term_adopt_unlock', 'term_answer', 'term_env_notice', 'term_list', 'term_read', 'term_remote_offer_answer',
  'term_remote_offer_send', 'term_remote_pending', 'term_remote_withdraw', 'term_send', 'term_status', 'term_stop', 'term_view_available', 'term_view_close',
  'term_view_history', 'term_view_input', 'term_view_open', 'term_view_pane', 'term_view_remote_granted',
  'term_view_set', 'term_view_state', 'term_viewed_stop',
  'toast_click', 'toast_painted', 'tray_available', 'ui_log', 'update_remote_request', 'update_remote_status',
  'usage_get', 'usage_recalc', 'usage_summary', 'vibrate', 'win_ctl',
])
