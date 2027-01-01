begin;

alter table relay.mail_tip_texts disable trigger mail_tip_texts_keep;
update relay.mail_tips set v = 3 where v = 4;
delete from relay.mail_tip_texts where v = 4;
alter table relay.mail_tip_texts enable trigger mail_tip_texts_keep;

commit;
