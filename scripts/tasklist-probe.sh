#!/usr/bin/env bash
set -euo pipefail

source_kind=$1
repo_root=$2
probe_root=$(mktemp -d)
trap 'rm -rf -- "${probe_root}"' EXIT
agent_root=${probe_root}/agent
work_root=${probe_root}/work
session_root=${probe_root}/session
mkdir -- "${agent_root}" "${work_root}" "${session_root}"
git -C "${work_root}" init -q

load_flags=()
coload_flags=()
case ${source_kind} in
	installed)
		home_root=${probe_root}/home
		mkdir -- "${home_root}"
		IFS=: read -r -a path_parts <<<"${PATH}"
		filtered_path=""
		for part in "${path_parts[@]}"; do
			[[ ${part} == */node_modules/.bin ]] && continue
			filtered_path="${filtered_path:+${filtered_path}:}${part}"
		done
		export PATH="${filtered_path}"
		pi_bin=$(command -v pi)
		jq -n --arg path "${repo_root}" '{packages:[$path]}' >"${agent_root}/settings.json"
		;;
	temporary)
		load_flags=(--no-extensions --extension "${repo_root}/extensions/tasklist/index.ts")
		coload_flags=("${load_flags[@]}"
			--extension "${repo_root}/extensions/agents/index.ts"
			--extension "${repo_root}/extensions/agents-ui/index.ts"
			--extension "${repo_root}/extensions/work-timing/index.ts"
			--extension "${repo_root}/extensions/status-footer/index.ts")
		;;
	*) exit 2 ;;
esac

run_pi() (
	cd -- "${work_root}"
	export PI_CODING_AGENT_DIR="${agent_root}" PI_OFFLINE=1 PI_EXTENSIONS_PROBE_PACKAGE_ROOT="${repo_root}"
	if [[ ${source_kind} == installed ]]; then
		env -i PATH="${PATH}" HOME="${home_root}" TMPDIR="${TMPDIR:-/tmp}" TERM=dumb \
			PI_CODING_AGENT_DIR="${PI_CODING_AGENT_DIR}" PI_OFFLINE="${PI_OFFLINE}" PI_TELEMETRY=0 \
			PI_EXTENSIONS_PROBE_PACKAGE_ROOT="${PI_EXTENSIONS_PROBE_PACKAGE_ROOT}" \
			timeout --signal=TERM --kill-after=5s 45s "${pi_bin}" --no-skills --no-context-files --no-approve "$@"
	else
		pi --no-skills --no-context-files --no-approve "$@"
	fi
)

run_rpc() { run_pi --mode rpc --no-session "$@"; }

probe_extension="${work_root}/probe.ts"
cat >"${probe_extension}" <<'EOF'
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const packageRoot = process.env.PI_EXTENSIONS_PROBE_PACKAGE_ROOT ?? "";

const isPackagePath = (value: unknown): boolean =>
	typeof value === "string" && packageRoot.length > 0 && (value === packageRoot || value.startsWith(packageRoot + "/"));
const publicNames = ["invoke_agent", "message_agent", "list_agents", "wait_agents", "stop_agent", "release_agent", "agent_candidate", "bash", "tasklist"];

export default function probe(pi: ExtensionAPI): void {
	pi.registerCommand("tasklist-probe", {
		description: "Redacted Tasklist package probe",
		handler: async () => {
			const tools = pi.getAllTools();
			const tool = tools.find((candidate) => candidate.name === "tasklist");
			const catalog = publicNames.every((name) => {
				const matches = tools.filter((candidate) => candidate.name === name);
				return matches.length === 1 && isPackagePath(matches[0]?.sourceInfo?.path);
			});
			pi.appendEntry("tasklist-probe", {
				tool: tool !== undefined,
				source: isPackagePath(tool?.sourceInfo?.path),
				catalog,
				todo: tools.some((candidate) => candidate.name === "todo"),
			});
		},
	});
}
EOF

rpc_output=$(printf '%s\n' \
	'{"type":"get_commands"}' \
	'{"type":"prompt","message":"/tasklist-probe"}' \
	'{"type":"get_entries"}' | run_rpc "${load_flags[@]}" --extension "${probe_extension}")
count_registration() {
	jq -s --arg source "${source_kind}" --argjson present "$1" '
		[.[] | select(.type == "response" and .command == "get_entries" and .success == true)
		| .data.entries[]? | select(.type == "custom" and .customType == "tasklist-probe")
		| .data | select(.tool == $present and .source == $present and .todo == false
			and ($source != "installed" or .catalog == $present))] | length'
}
present_count=$(count_registration true <<<"${rpc_output}")
probe_command_count=$(jq -s '[.[] | select(.type == "response" and .command == "get_commands" and .success == true) | .data.commands[]? | select(.name == "tasklist-probe")] | length' <<<"${rpc_output}")
[[ ${present_count} -ge 1 ]]
[[ ${probe_command_count} -eq 1 ]]

off_output=$(printf '%s\n' \
	'{"type":"prompt","message":"/tasklist-probe"}' \
	'{"type":"get_entries"}' | run_rpc --no-extensions --extension "${probe_extension}")
off_count=$(count_registration false <<<"${off_output}")
[[ ${off_count} -ge 1 ]]

coload_extension="${work_root}/coload-probe.ts"
cat >"${coload_extension}" <<'EOF'
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function probe(pi: ExtensionAPI): void {
	pi.registerCommand("tasklist-coload-probe", {
		description: "Redacted co-load probe",
		handler: async () => {
			const tools = pi.getAllTools().map((tool) => tool.name);
			const commands = pi.getCommands().map((command) => command.name);
			pi.appendEntry("tasklist-coload", {
				tasklist: tools.includes("tasklist"),
				managed: ["invoke_agent", "message_agent", "list_agents", "wait_agents", "stop_agent", "release_agent", "agent_candidate"].every(name => tools.includes(name)),
				agents: commands.includes("agents"),
				ui: commands.includes("agents-ui"),
			});
		},
	});
}
EOF

coload_output=$(printf '%s\n' \
	'{"type":"prompt","message":"/tasklist-coload-probe"}' \
	'{"type":"get_entries"}' | run_rpc "${coload_flags[@]}" --extension "${coload_extension}")

coload_count=$(jq -s '[.[] | select(.type == "response" and .command == "get_entries" and .success == true) | .data.entries[]? | select(.type == "custom" and .customType == "tasklist-coload" and .data.tasklist == true and .data.managed == true and .data.agents == true and .data.ui == true)] | length' <<<"${coload_output}")
[[ ${coload_count} -ge 1 ]]

synthetic_extension="${work_root}/synthetic.ts"
cat >"${synthetic_extension}" <<'EOF'
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function probe(pi: ExtensionAPI): void {
	let turn = 0;
	pi.registerProvider("wf-probe", {
		baseUrl: "http://invalid.invalid",
		apiKey: "synthetic-not-a-credential",
		api: "openai-completions",
		models: [{ id: "fixture", name: "Fixture", reasoning: false, input: ["text"], contextWindow: 128000, maxTokens: 1024, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
		streamSimple(model) {
			const stream = createAssistantMessageEventStream();
			const call = turn++;
			void (async () => {
				const message: AssistantMessage = { role: "assistant", api: model.api, provider: model.provider, model: model.id, timestamp: Date.now(), stopReason: "stop", content: [], usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
				stream.push({ type: "start", partial: message });
				if (call === 0) {
					const toolCall = { type: "toolCall" as const, id: "probe-open", name: "tasklist", arguments: { operation: "set", title: "Synthetic tasklist probe", tasks: [{ id: "t", title: "Task" }] } };
					message.content = [toolCall];
					message.stopReason = "toolUse";
					stream.push({ type: "toolcall_start", contentIndex: 0, partial: message });
					stream.push({ type: "toolcall_delta", contentIndex: 0, delta: JSON.stringify(toolCall.arguments), partial: message });
					stream.push({ type: "toolcall_end", contentIndex: 0, toolCall, partial: message });
					stream.push({ type: "done", reason: "toolUse", message });
					stream.end();
					return;
				}
				message.content = [{ type: "text", text: "PROBE_DONE" }];
				stream.push({ type: "text_start", contentIndex: 0, partial: message });
				stream.push({ type: "text_delta", contentIndex: 0, delta: "PROBE_DONE", partial: message });
				stream.push({ type: "text_end", contentIndex: 0, content: "PROBE_DONE", partial: message });
				stream.push({ type: "done", reason: "stop", message });
				stream.end();
			})();
			return stream;
		},
	});
}
EOF

synthetic_output=$(run_pi "${load_flags[@]}" --extension "${synthetic_extension}" \
	--model wf-probe/fixture --session-dir "${session_root}" -p "run the synthetic tasklist" 2>&1)

grep -Fq 'PROBE_DONE' <<<"${synthetic_output}"
session_file=$(find "${session_root}" -name '*.jsonl' -print -quit)
[[ -n ${session_file} ]]
snapshot_count=$(jq -s '[.[] | select(.type == "custom" and .customType == "tasklist.state")] | length' "${session_file}")
[[ ${snapshot_count} -ge 1 ]]
title=$(jq -sr '[.[] | select(.type == "custom" and .customType == "tasklist.state")] | last | .data.state.title' "${session_file}")
[[ ${title} == "Synthetic tasklist probe" ]]

jq -cn --arg source "${source_kind}" '
	{result:"pass",source:$source}
	+ (if $source == "installed" then {fixture:"synthetic-tasklist"} else {} end)
	+ {tool:1,source_identity:1,extension_off_tool:0,coload:1,synthetic_snapshots:1}'
