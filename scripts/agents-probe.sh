#!/usr/bin/env bash
set -euo pipefail

source_kind=$1
repo_root=$2
probe_root=$(mktemp -d)
trap 'rm -rf -- "${probe_root}"' EXIT
agent_root=${probe_root}/agent
work_root=${probe_root}/work
mkdir -- "${agent_root}" "${work_root}"
git -C "${work_root}" init -q

load_flags=()
case ${source_kind} in
	installed)
		jq -n --arg path "${repo_root}" '{packages:[$path]}' >"${agent_root}/settings.json"
		;;
	temporary)
		load_flags=(--no-extensions
			--extension "${repo_root}/extensions/agents/index.ts"
			--extension "${repo_root}/extensions/agents-ui/index.ts")
		;;
	*) exit 2 ;;
esac

probe_extension="${work_root}/probe.ts"
cat >"${probe_extension}" <<'EOF'
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const packageRoot = process.env.PI_EXTENSIONS_PROBE_PACKAGE_ROOT ?? "";

const isPackagePath = (value: unknown): boolean =>
	typeof value === "string" && packageRoot.length > 0 && (value === packageRoot || value.startsWith(packageRoot + "/"));

export default function probe(pi: ExtensionAPI): void {
	pi.registerCommand("agent-probe", {
		description: "Redacted agent package probe",
		handler: async () => {
			const tools = pi.getAllTools();
			const commands = pi.getCommands();
			const peerTools = ["invoke_agent", "message_agent", "list_agents", "wait_agents", "stop_agent", "release_agent", "agent_candidate"].map(name => tools.find(tool => tool.name === name));
			const managed = peerTools.every(tool => tool !== undefined);
			const managedSource = peerTools.every(tool => isPackagePath(tool?.sourceInfo?.path));
			const ui = commands.some((command) => command.name === "agents-ui" && isPackagePath(command.sourceInfo?.path));
			pi.appendEntry("agents-probe", { managed, managedSource, ui });
		},
	});
}
EOF

run_probe() (
	cd -- "${work_root}"
	printf '%s\n' \
		'{"type":"get_commands"}' \
		'{"type":"prompt","message":"/agent-probe"}' \
		'{"type":"get_entries"}' |
		PI_EXTENSIONS_PROBE_PACKAGE_ROOT="${repo_root}" PI_CODING_AGENT_DIR="${agent_root}" PI_OFFLINE=1 pi \
			--mode rpc --no-session --no-skills --no-context-files --no-approve \
			"$@" --extension "${probe_extension}"
)

rpc_output=$(run_probe "${load_flags[@]}")
tool_count=$(jq -s '[.[] | select(.type == "response" and .command == "get_entries" and .success == true) | .data.entries[]? | select(.type == "custom" and .customType == "agents-probe" and .data.managed == true and .data.managedSource == true and .data.ui == true)] | length' <<<"${rpc_output}")
command_count=$(jq -s '[.[] | select(.type == "response" and .command == "get_commands" and .success == true) | .data.commands[]? | select(.name == "agents")] | length' <<<"${rpc_output}")
ui_count=$(jq -s '[.[] | select(.type == "response" and .command == "get_commands" and .success == true) | .data.commands[]? | select(.name == "agents-ui")] | length' <<<"${rpc_output}")
[[ ${tool_count} -ge 1 ]]
[[ ${command_count} -eq 1 ]]
[[ ${ui_count} -eq 1 ]]

off_output=$(run_probe --no-extensions)
off_count=$(jq -s '[.[] | select(.type == "response" and .command == "get_entries" and .success == true) | .data.entries[]? | select(.type == "custom" and .customType == "agents-probe" and .data.managed == false and .data.managedSource == false and .data.ui == false)] | length' <<<"${off_output}")
off_command_count=$(jq -s '[.[] | select(.type == "response" and .command == "get_commands" and .success == true) | .data.commands[]? | select(.name == "agents" or .name == "agents-ui")] | length' <<<"${off_output}")
[[ ${off_count} -ge 1 ]]
[[ ${off_command_count} -eq 0 ]]

jq -cn --arg source "${source_kind}" '{result:"pass",source:$source,managed_tool:1,command:1,ui:1,source_identity:1,extension_off_managed_tool:0,extension_off_ui:0}'
