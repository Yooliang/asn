#!/usr/bin/env bash
# 發佈與發佈前演練共用：檢查下載回來的產物、取出 LICENSE.md 核對雜湊、產生 SOURCE.txt 與 SHA256SUMS，
# 並把 attest 的 subject-path（dist/*.tar.xz、dist/WezTerm-windows-*.zip）用 shell 展開列出來。
# ARM 包另放一個資料夾，雜湊與來源說明是分開的 SHA256SUMS.aarch64、SOURCE.aarch64.txt（和追加到既有 release 的那條路同一支腳本產生）。
# 用法：wezterm-release-prepare.sh <dist 資料夾> <ARM 的 dist 資料夾>；必要環境變數：UPSTREAM_TAG、ASN_SUFFIX、UPSTREAM_SHA、PATCH_SHA、RUST_VERSION、LICENSE_SHA256、RUN_URL、COMMIT_SHA、REPO
set -euo pipefail
DIST="${1:?用法：$0 <dist> <dist-aarch64>}"
ARM_DIST="${2:?用法：$0 <dist> <dist-aarch64>}"
: "${UPSTREAM_TAG:?}" "${ASN_SUFFIX:?}" "${UPSTREAM_SHA:?}" "${PATCH_SHA:?}" "${RUST_VERSION:?}" "${LICENSE_SHA256:?}" "${RUN_URL:?}" "${COMMIT_SHA:?}" "${REPO:?}"
# ARM 剛好兩個，名稱要對（x64 的資料夾混進 ARM 包會被下面「剛好 5 個」擋下）
node "$(dirname "${BASH_SOURCE[0]}")/wezterm-aarch64-release.mjs" prepare "$ARM_DIST"
cd "$DIST"
ls -la
[ "$(ls -1 ./*.tar.xz | wc -l)" = 5 ] || { echo "::error::Linux 產物不是 5 個" >&2; exit 1; }
[ "$(ls -1 WezTerm-windows-*.zip | wc -l)" = 1 ] || { echo "::error::Windows 產物不是 1 個" >&2; exit 1; }
[ -f "WezTerm-windows-${UPSTREAM_TAG}-${ASN_SUFFIX}.zip" ] || { echo "::error::Windows 產物的檔名不是這一版（${ASN_SUFFIX}）" >&2; exit 1; }
for l in Debian10 Debian11 Debian12 Ubuntu20.04 Ubuntu22.04; do
  [ -f "wezterm-${UPSTREAM_TAG}-${ASN_SUFFIX}.${l}.tar.xz" ] || { echo "::error::缺 ${l} 的包" >&2; exit 1; }
done
unzip -p WezTerm-windows-*.zip LICENSE.md > LICENSE.md
[ "$(sha256sum LICENSE.md | cut -d' ' -f1)" = "$LICENSE_SHA256" ] || { echo "::error::LICENSE.md 雜湊不符" >&2; exit 1; }
cat > SOURCE.txt <<TXT
WezTerm ${UPSTREAM_TAG}（ASN 自行建置 ${ASN_SUFFIX}，多套用上游 #7706 與 ASN 修補）
上游：https://github.com/wezterm/wezterm  tag ${UPSTREAM_TAG}  commit ${UPSTREAM_SHA}
額外套用：上游 commit ${PATCH_SHA}（#7706）；ASN 修補 patches/wezterm/（清單見 docs/design/WEZTERM-自建修改清單.md）
Rust：${RUST_VERSION}；cargo build --locked --release
建置紀錄：${RUN_URL}（commit ${COMMIT_SHA}）
驗證：gh attestation verify <檔案> -R ${REPO}
各壓縮檔裡也各有一份 SOURCE.txt，記錄該包自己的建置環境。
TXT
sha256sum ./*.tar.xz WezTerm-windows-*.zip | sed 's#\([ *]\)\./#\1#' > SHA256SUMS
cat SHA256SUMS
{
  echo '### SHA256SUMS'; echo; echo '```'; cat SHA256SUMS; echo '```'; echo
  echo '### attest 的 subject（shell 展開後）'; echo; echo '```'
  ls -1 ./*.tar.xz WezTerm-windows-*.zip | sed 's#^\./#dist/#; t; s#^#dist/#'
  echo '```'
} | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
