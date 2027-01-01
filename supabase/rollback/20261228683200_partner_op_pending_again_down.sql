begin;

drop function if exists public.asn_relay_partner_op_pending(text, boolean);
alter table relay.partner_ops drop column if exists again;

commit;
