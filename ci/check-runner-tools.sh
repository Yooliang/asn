#!/usr/bin/env bash
set -uo pipefail

list="$(dirname "${BASH_SOURCE[0]}")/runner-tools.tsv"
job=""
all=0

usage() {
  echo "用法：check-runner-tools.sh [--all | --job <workflow 檔名>:<工作>] [--list <清單檔>]" >&2
  exit 2
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --all) all=1 ;;
    --job) [ "$#" -ge 2 ] || usage; job="$2"; shift ;;
    --list) [ "$#" -ge 2 ] || usage; list="$2"; shift ;;
    *) usage ;;
  esac
  shift
done

if [ "$all" = 0 ] && [ -z "$job" ]; then
  ref="${GITHUB_WORKFLOW_REF:-}"
  ref="${ref%%@*}"
  [ -n "$ref" ] && [ -n "${GITHUB_JOB:-}" ] || usage
  job="${ref##*/}:$GITHUB_JOB"
fi
[ -r "$list" ] || { echo "::error::讀不到機器工具清單：$list" >&2; exit 2; }

in_job() {
  [ "$all" = 1 ] || [ "$1" = "*" ] || [[ ",$1," == *",$job,"* ]]
}

at_least() {
  local -a have want
  local i
  IFS=. read -r -a have <<< "$1"
  IFS=. read -r -a want <<< "$2"
  for i in "${!want[@]}"; do
    [ "$((10#${have[$i]:-0}))" -gt "$((10#${want[$i]}))" ] && return 0
    [ "$((10#${have[$i]:-0}))" -lt "$((10#${want[$i]}))" ] && return 1
  done
  return 0
}

problem_of() {
  local kind="$1" name="$2" min="$3" one alias var out found=""
  local -a names lost=()
  case "$kind" in
    指令)
      for one in $name; do
        found=""
        IFS='|' read -r -a names <<< "$one"
        for alias in "${names[@]}"; do
          found="$(type -P "$alias")" && break
        done
        [ -n "$found" ] || lost+=("${names[0]}")
      done
      [ "${#lost[@]}" -eq 0 ] || { echo "找不到 ${lost[*]}"; return; }
      [ "$min" = "-" ] && return
      out="$("$found" --version 2>&1)"
      [[ "$out" =~ ([0-9]+(\.[0-9]+)+) ]] || { echo "看不出 $name 的版本，至少要 $min"; return; }
      at_least "${BASH_REMATCH[1]}" "$min" || echo "$name 的版本 ${BASH_REMATCH[1]} 太舊，至少要 $min"
      ;;
    帳號)
      [ "$(id -u)" != 0 ] || echo "現在用 root 在跑，要換成一般帳號"
      ;;
    路徑)
      var="${name%%/*}"
      [ -n "${!var:-}" ] || { echo "環境變數 $var 沒有設"; return; }
      [ -e "${!var}/${name#*/}" ] || echo "$var 底下找不到 ${name#*/}"
      ;;
    免密碼)
      "$name" -n true > /dev/null 2>&1 || echo "$name 要輸入密碼或不能用"
      ;;
    *) echo "清單寫了不認得的種類「$kind」" ;;
  esac
}

checked=0
missing=()
warned=()
packages=()
first=1
while IFS=$'\t' read -r kind name package by min jobs why; do
  if [ "$first" = 1 ]; then first=0; continue; fi
  case "$by" in 機器必備 | 機器建議) ;; *) continue ;; esac
  in_job "$jobs" || continue
  checked=$((checked + 1))
  problem="$(problem_of "$kind" "$name" "$min" < /dev/null)"
  [ -n "$problem" ] || continue
  line="$problem"
  [ "$package" = "-" ] || line="$line（套件：$package）"
  line="$line。$why"
  if [ "$by" = 機器必備 ]; then
    missing+=("$line")
    [ "$package" = "-" ] || packages+=("$package")
  else
    warned+=("$line")
  fi
done < "$list"

[ "$checked" -gt 0 ] || { echo "::error::清單是空的或讀不懂：$list" >&2; exit 2; }
scope="${job:-整份清單}"

for line in "${warned[@]}"; do echo "::warning::這台機器建議補上：$line"; done
if [ "${#missing[@]}" -gt 0 ]; then
  {
    echo "這台機器有 ${#missing[@]} 項不合（$scope）："
    printf -- '- %s\n' "${missing[@]}"
    if [ "${#packages[@]}" -gt 0 ]; then printf '要裝：'; printf '%s\n' "${packages[@]}" | paste -sd ' '; fi
    echo "完整清單：ci/runner-tools.tsv"
  } | tee -a "${GITHUB_STEP_SUMMARY:-/dev/null}"
  printf '::error::這台機器缺東西，還沒開始跑就停下：%s\n' "${missing[@]%%。*}"
  exit 1
fi
echo "機器工具都在：對了 $checked 項（$scope）"
