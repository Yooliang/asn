begin;

select cron.schedule('relay-purge-requests-90d', '19 3 * * *', $$
  delete from relay.launches where created_at < now() - interval '90 days';
  delete from relay.partner_ops where created_at < now() - interval '90 days';
  delete from relay.room_confirms where created_at < now() - interval '90 days';
  delete from relay.room_card_requests where created_at < now() - interval '90 days';
  delete from relay.term_requests where created_at < now() - interval '90 days';
$$);

select cron.schedule('relay-purge-attempts', '21 3 * * *', $$
  delete from relay.person_invites where used_at is null and expires_at < now() - interval '90 days';
  delete from relay.invite_attempts where at < now() - interval '1 day';
  delete from relay.room_wakes where not card and at < now() - interval '1 day';
$$);

commit;
