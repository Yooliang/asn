begin;

set local lock_timeout = '5s';

do $patch$
declare
  v_def text := pg_get_functiondef('public.asn_relay_compact_notice(text,text,integer,text,text,integer,text,integer)'::regprocedure);
  v_pair text[];
begin
  if (position('asn-bridge remote handoff off' in v_def) > 0) = false then
    return;
  end if;
  foreach v_pair slice 1 in array array[
    array['    v_how := case when relay.node_no_screen(p_node) then ''到手機或電腦的 ASN，打開「'' || v_win || ''」的選單，按「換班接手」。'' else ''到 設定 → 設備 → '' || v_dev || '' → 工作管理員，按「交接」。'' end;',
      '    v_how := ''到 設定 → 設備 → '' || v_dev || '' → 工作管理員，按「交接」。'';'],
    array['                  || case when relay.node_no_screen(p_node) then ''新視窗在 ASN 的內建終端，從手機或電腦看。不想自動交接：在「'' || v_dev || ''」執行 asn-bridge remote handoff off。'' else ''不想自動交接：設定 → 進階設定 → Claude，取消勾選「壓縮 '' || v_n || '' 次自動交接」。'' end',
      '                  || ''不想自動交接：設定 → 進階設定 → Claude，取消勾選「壓縮 '' || v_n || '' 次自動交接」。'''],
    array[''' 次。'' || case when relay.node_no_screen(p_node) then ''「'' || v_dev || ''」的自動交接關著，或遠端管理沒開（換了你也看不到新視窗），所以只提醒。'' || E''\n'' || ''要換班，先確認「設定 → 安全性」裡「允許我的其他設備」開頭的那一項開著，再'' else ''你在設定裡取消了自動交接，所以只提醒。'' || E''\n'' end
',
      ''' 次。你在設定裡取消了自動交接，所以只提醒。'' || E''\n''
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
