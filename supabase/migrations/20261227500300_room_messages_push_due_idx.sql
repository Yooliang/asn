create index concurrently room_messages_push_due_idx on relay.room_messages (from_node) where push_due is not null;
