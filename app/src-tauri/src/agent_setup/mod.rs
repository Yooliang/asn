//! 新電腦上替使用者裝好 AI 引擎（#628）。這一層只放「驗過再執行」的共用零件與各家的安裝流程；
//! 所有東西都從官方網域下載、比對雜湊、驗數位簽章，通過才執行，不跑網路上抓下來的腳本。
//! 不讀、不寫任何登入資料。

pub mod agy_install;
pub mod authenticode;
pub mod claude_install;
pub mod claude_login;
pub mod codex_install;
pub mod device_login;
pub mod device_remote;
pub mod link;
pub mod login;
pub mod login_gate;
pub mod net;
pub mod npm_install;
pub mod npm_latest;
pub mod phone;
pub mod pi_version;
pub mod proc;
pub mod remote;
pub mod setup;
pub mod switch;
pub mod verified_install;
