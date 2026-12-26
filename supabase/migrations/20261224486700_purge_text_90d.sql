begin;

select cron.schedule('relay-purge-text-90d', '19 3 * * *', $$
  update relay.launches set first_message = null where first_message is not null and created_at < now() - interval '90 days';
  update relay.partner_ops set note = null where note is not null and created_at < now() - interval '90 days';
  update relay.room_confirms set summary = '（超過 90 天，內容已刪除）' where summary <> '（超過 90 天，內容已刪除）' and created_at < now() - interval '90 days';
  update relay.room_card_requests set summary = '（超過 90 天，內容已刪除）' where summary <> '（超過 90 天，內容已刪除）' and created_at < now() - interval '90 days';
  delete from relay.person_invites where used_at is null and expires_at < now() - interval '90 days';
$$);

commit;
