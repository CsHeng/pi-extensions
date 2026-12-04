#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
[[ $# -le 1 ]] || { printf 'Usage: %s [PACKAGE_ROOT]\n' "$0" >&2; exit 2; }
repo_root=$(realpath -- "${1:-${script_dir}/..}")
exec bash "${script_dir}/tasklist-probe.sh" installed "${repo_root}"
