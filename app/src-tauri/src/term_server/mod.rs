//! 無頭機內建終端服務（term-server）的通道與協定（#2863 PR2-1a）。
//! 本機的 Unix socket：`<ASN 資料夾>/term/term.sock`，目錄 0700、socket 0600，只有同一個使用者連得進來。
//! 這一張只有「協定＋server 骨架＋client」，沒有真的 pty、沒有子命令，**尚未接線**：PR2-1b 接真 pty 後端、PR2-2 的 PtyTerms 才會用 client。
//! 只在 Linux 編（對端身分用 SO_PEERCRED，自己的身分用 geteuid；libc 只在 Linux 與安卓相依）；不依賴 tauri、不掛 gui。
pub(crate) mod backend;
pub(crate) mod client;
pub(crate) mod proto;
pub(crate) mod server;

#[cfg(test)]
mod tests;
