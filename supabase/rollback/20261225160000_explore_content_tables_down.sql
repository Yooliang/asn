begin;

do $$
begin
  if exists (select 1 from relay.explore_categories) or exists (select 1 from relay.explore_news)
     or exists (select 1 from relay.explore_products) or exists (select 1 from relay.explore_ads) then
    raise exception 'explore tables still hold content, export it first';
  end if;
end;
$$;

drop table relay.explore_ads;
drop table relay.explore_products;
drop table relay.explore_news;
drop table relay.explore_categories;
drop function relay.explore_item_guard();
drop function relay.explore_category_guard();

commit;
