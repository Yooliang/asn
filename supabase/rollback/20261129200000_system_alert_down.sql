-- 回復 20261129200000_system_alert.sql：砍新函式、輔助函式、索引與欄位。已寫的告警訊息留在群組裡（from_kind 仍是 system，只是沒有 sys_topic）。
begin;

drop function if exists public.asn_relay_system_alert(text, text, text, text, text, text);
drop function if exists relay.alert_sentence(text);
drop function if exists relay.alert_clean(text, integer);
drop index if exists relay.room_messages_alert_node_idx;
drop index if exists relay.room_messages_alert_room_idx;
alter table relay.room_messages drop constraint if exists room_messages_sys_topic_check;
alter table relay.room_messages drop column if exists sys_topic;

commit;
