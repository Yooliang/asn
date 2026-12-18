begin;

set local lock_timeout = '5s';

alter table relay.messages drop constraint messages_reply_to_fkey;
alter table relay.messages add constraint messages_reply_to_fkey
  foreign key (reply_to) references relay.messages(id) on delete set null not valid;

commit;

alter table relay.messages validate constraint messages_reply_to_fkey;
