begin;

drop table if exists
  relay._backup_xisu_20261023_messages,
  relay._backup_xisu_20261023_launches,
  relay._backup_xisu_20261023_rooms,
  relay._backup_xisu_20261023_tenants,
  relay._backup_xisu_20261023_nodes;

commit;
