use crate::i18n;
use crate::settings::ui_lang;
use tauri::{AppHandle, Manager};

fn title_in(lang: &str, label: &str) -> Option<String> {
    Some(match label {
        "setup-progress" => i18n::text(lang, "native_win.setup", &[]),
        _ if crate::wins::is_fp_show_label(label) => i18n::text(lang, "fp_show.title", &[]),
        _ if label.starts_with("toast-") => i18n::text(lang, "native_win.toast", &[]),
        _ if label.starts_with("shot-") => i18n::text(lang, "native_win.shot", &[]),
        _ if label.starts_with("askpass-") => i18n::text(lang, "native_win.askpass", &[]),
        _ => return None,
    })
}

pub fn title(label: &str) -> String {
    title_in(ui_lang::current(), label).unwrap_or_else(|| "ASN".into())
}

pub fn relabel(app: &AppHandle) {
    crate::tray::relabel(app);
    for (label, win) in app.webview_windows() {
        if let Some(title) = title_in(ui_lang::current(), &label) {
            if let Err(e) = win.set_title(&title) {
                elog!("視窗 {label} 的標題換語言失敗：{e}");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn _6421_每扇小視窗的標題兩種語言都有_呼叫端給標題的視窗不動() {
        for (label, zh, en) in [
            ("setup-progress", "ASN 安裝並登入", "ASN: install and sign in"),
            ("panel-fpshow-2", "核對這台電腦", "Verify this computer"),
            ("toast-0-3", "ASN 提示", "ASN notification"),
            ("shot-1", "ASN 截圖", "ASN screenshot"),
            ("askpass-9", "ASN 密碼請求", "ASN password request"),
        ] {
            assert_eq!((title_in("zh-Hant", label).as_deref(), title_in("en", label).as_deref()), (Some(zh), Some(en)), "{label}");
        }
        for label in ["list", "chat-6162", "panel-guide", "panel-setting"] {
            assert_eq!(title_in("en", label), None, "{label}");
        }
    }

    #[test]
    fn _6421_建視窗的地方不再自己寫中文標題() {
        for (name, src) in [("wins.rs", include_str!("../shell/wins.rs")), ("shot.rs", include_str!("../media/shot.rs")), ("dialog.rs", include_str!("../askpass/dialog.rs"))] {
            let code = crate::settings::src_scan::prod_source(&src);
            assert!(!code.contains(".title(\""), "{name}");
        }
    }
}
