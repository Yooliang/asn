begin;

alter table relay.mail_tip_texts disable trigger mail_tip_texts_keep;
update relay.mail_tips set v = 2 where v = 3;
delete from relay.mail_tip_texts where v = 3;
alter table relay.mail_tip_texts enable trigger mail_tip_texts_keep;

commit;
