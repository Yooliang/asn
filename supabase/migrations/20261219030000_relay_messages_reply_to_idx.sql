create index concurrently messages_reply_to_idx on relay.messages (reply_to) where reply_to is not null;
