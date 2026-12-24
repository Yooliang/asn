begin;

drop function if exists public.asn_account_projects(uuid, jsonb, bigint);
drop function if exists relay.projects_ok(jsonb);
drop function if exists relay.project_num_ok(jsonb, numeric);
drop table if exists relay.account_projects;

commit;
