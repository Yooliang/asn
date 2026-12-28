begin;

drop function if exists relay.dm_migration_check(uuid, integer);
drop function if exists relay.dm_rollback_step(uuid, jsonb, integer);
drop function if exists relay.dm_migrate_step(uuid, jsonb, integer, integer);
drop function if exists relay.dm_step(uuid, text[], integer, integer, jsonb);
drop function if exists relay.dm_return_marks_batch(uuid, integer, jsonb);
drop function if exists relay.dm_return_batch(uuid, integer, jsonb);
drop function if exists relay.dm_person_screens(uuid, uuid);
drop function if exists relay.dm_covered(text, text, text, bigint, timestamptz);
drop function if exists relay.dm_attachments_batch(uuid, integer);
drop function if exists relay.dm_merge_batch(uuid, integer);
drop function if exists relay.dm_adopt(uuid, text, text);
drop function if exists relay.dm_marks_batch(uuid, integer, jsonb);
drop function if exists relay.dm_copy_batch(uuid, integer, integer, jsonb);
drop function if exists relay.dm_resequence(text);
drop function if exists relay.dm_fill_replies(text, bigint);
drop function if exists relay.dm_sync_marks(text, bigint);
drop function if exists relay.dm_import_cursor(text, text, text, int8multirange, bigint, timestamptz, timestamptz);
drop function if exists relay.dm_ever_on(uuid);
drop function if exists relay.dm_identity_now(text);
drop function if exists relay.dm_letter_ends(uuid);
drop function if exists relay.dm_seats(text);
drop function if exists relay.dm_seat(text);

commit;
