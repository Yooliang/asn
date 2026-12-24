create unique index concurrently room_messages_client_uidx on relay.room_messages (from_node, client_id) where client_id is not null;
