begin;

do $patch$
declare
  v_def text := pg_get_functiondef('public.asn_relay_compact_notice(text,text,integer,text,text,integer,text,integer)'::regprocedure);
  v_pair text[];
begin
  if (position('remind_no_balance' in v_def) > 0) = false then
    return;
  end if;
  foreach v_pair slice 1 in array array[
    array['''remind_unknown'', ''remind_no_balance'', ''remind_off''',
      '''remind_unknown'', ''remind_off'''],
    array['           when ''remind_no_balance''
             then ''「'' || v_win || ''」這次開窗後已壓縮 '' || p_count || '' 次，帳戶的餘額用完了，沒有自動交接。'' || E''\n''
                  || ''做了這些：只寄這封信，沒有動那個視窗。'' || E''\n''
                  || ''儲值後，'' || v_how
           when ''remind_off''
',
      '           when ''remind_off''
']] loop
    if array_length(string_to_array(v_def, v_pair[1]), 1) is distinct from 2 then
      raise exception 'asn_relay_compact_notice：找不到唯一一處要換的地方，沒有改';
    end if;
    v_def := replace(v_def, v_pair[1], v_pair[2]);
  end loop;
  execute v_def;
end
$patch$;

commit;
