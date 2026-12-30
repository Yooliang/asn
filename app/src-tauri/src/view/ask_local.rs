//! 本人在這台電腦的對話裡回答自己夥伴的詢問框（#2439）。
//!
//! 取框和送鍵都用手機那一支（`partner_phone_offer`／`partner_phone_answer`）：送之前重核畫面、哪些選項能按，
//! 兩邊是同一份。能呼叫那兩支的只有 `perm_remote` 和這裡；這裡的兩個命令只登記在電腦版的指令清單，
//! 只有本機畫面叫得到（外掛、命令列、後台都碰不到）。延遲啟用與按住在畫面的詢問框元件。
//!
//! 和「權限框傳到其他設備」那個開關無關：這條路的內容不離開這台電腦。

use std::sync::Arc;

use serde_json::Value;
use tauri::State;

use crate::launch;
use crate::launch::term::LiveTerms;
use crate::partner::id::PartnerId;

/// 這一位現在有沒有可以在對話裡回答的框。回和手機收到的同一份內容；沒有框、讀不到都回空（工具列那行提示照舊留著）
#[tauri::command]
pub(crate) async fn partner_ask_offer(app: State<'_, crate::App>, terms: State<'_, Arc<LiveTerms>>, partner_id: PartnerId, lang: String) -> Result<Option<Value>, String> {
    // 畫面巡檢沒說這一位停在框上，就不去讀它的畫面
    let waiting = launch::term::askable_partners().contains(&partner_id);
    if !waiting {
        return Ok(None);
    }
    let terms = terms.inner().clone();
    let offer = launch::blocking_timeout(move || Ok(launch::term::partner_phone_offer(&terms, &partner_id).ok().filter(|o| !o.is_login_code()))).await?;
    Ok(offer.map(|o| {
        let mut body = crate::perm_remote::offer_body(&o);
        launch::screen_reading::add_to(&app.data_dir, &o, &lang, &mut body);
        body
    }))
}

#[tauri::command]
pub(crate) async fn partner_ask_choose(app: State<'_, crate::App>, terms: State<'_, Arc<LiveTerms>>, partner_id: PartnerId, hash: String, n: u32) -> Result<bool, String> {
    let terms = terms.inner().clone();
    let (id, want) = (partner_id.to_string(), hash.clone());
    let sent = launch::blocking_timeout(move || launch::term::partner_phone_answer(&terms, &partner_id, &hash, n)).await;
    let (event, detail) = match &sent {
        Ok(_) => ("perm_local_done", ""),
        Err(e) => ("perm_local_failed", e.as_str()),
    };
    crate::term_remote::log_event(&app.data_dir, event, &id, &want, 0, &launch::term::mismatch_detail(&want, detail));
    let code = sent?;
    Ok(match &app.relay {
        Some(relay) => super::note_answer(relay, &id, code).await,
        None => false,
    })
}
