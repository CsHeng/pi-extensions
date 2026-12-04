#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
repo_root=$(realpath -- "${script_dir}/..")
exec bash "${script_dir}/tasklist-probe.sh" temporary "${repo_root}"
