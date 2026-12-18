#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#![cfg_attr(not(desktop), allow(unused_variables))]

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    #[cfg(desktop)]
    if asn_lib::cli::is_subcommand(&args) {
        std::process::exit(asn_lib::cli::run_attached(&args));
    }
    // 工作排程每 5 分鐘叫一次的守護（ASN 意外關閉時自動重開，todo-next-191 B1）：不開視窗、判斷一次就結束
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    if args.iter().any(|a| a == asn_lib::guard::GUARD_FLAG) {
        std::process::exit(asn_lib::guard::run_guard());
    }
    // 解除安裝前（installer-hooks.nsh）：刪掉自動重開的排程，不開視窗；找不到不算錯
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    if args.iter().any(|a| a == asn_lib::guard::REMOVE_FLAG) {
        std::process::exit(asn_lib::guard::run_remove());
    }
    asn_lib::run()
}
