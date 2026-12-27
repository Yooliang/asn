create index concurrently room_messages_reply_legacy_idx on relay.room_messages (reply_to_legacy) where reply_to_legacy is not null;
