import { readdirSync } from "node:fs";

const lanes = {
	fast: [
		"agents-async-evaluator.test.ts",
		"agents-config-source.test.ts",
		"agents-context-delivery.test.ts",
		"agents-contract.test.ts",
		"agents-managed-dispatch.test.ts",
		"agents-managed-observer.test.ts",
		"agents-observability.test.ts",
		"agents-observation-hooks.test.ts",
		"agents-observation-metrics.test.ts",
		"agents-observer-events.test.ts",
		"agents-protocol-framing.test.ts",
		"agents-protocol.test.ts",
		"agents-recovery-discovery.test.ts",
		"agents-reliability.test.ts",
		"agents-render.test.ts",
		"agents-scheduler.test.ts",
		"agents-session-contracts.test.ts",
		"agents-session-supervisor.test.ts",
		"agents-telemetry.test.ts",
		"agents-ui-integration.test.ts",
		"agents-ui.test.ts",
		"cache-keepalive.test.ts",
		"execution-quiescence.test.ts",
		"fast-gpt.test.ts",
		"host-continuation-conformance.test.ts",
		"inspection-rows.test.ts",
		"jobs-ui.test.ts",
		"live-agents-e2e.test.ts",
		"notices-continuity.test.ts",
		"notices-recovery.test.ts",
		"notices.test.ts",
		"settlement.test.ts",
		"status-footer.test.ts",
		"tasklist-async-agents.test.ts",
		"tasklist-co-load.test.ts",
		"tasklist-command-barrier.test.ts",
		"tasklist-provider-schema.test.ts",
		"tasks-ui-records.test.ts",
		"tasks-ui-render.test.ts",
		"tasks-ui.test.ts",
		"tasks-view.test.ts",
		"usage-metrics.test.ts",
		"work-timing.test.ts",
	],
	isolated: [
		"agent-bark.test.ts",
		"agents-async-git-components.test.ts",
		"agents-async-host.test.ts",
		"agents-async-runtime.test.ts",
		"agents-candidates.test.ts",
		"agents-child-crash.test.ts",
		"agents-child-proof.test.ts",
		"agents-continuation.test.ts",
		"agents-delegation-probe.test.ts",
		"agents-evaluator.test.ts",
		"agents-extension.test.ts",
		"agents-git-read.test.ts",
		"agents-git-workspace.test.ts",
		"agents-guard.test.ts",
		"agents-guidance-guard.test.ts",
		"agents-guidance-native.test.ts",
		"agents-guidance.test.ts",
		"agents-host-contract.test.ts",
		"agents-managed-sessions.test.ts",
		"agents-native-observation.test.ts",
		"agents-offline-recovery.test.ts",
		"agents-peer-host.test.ts",
		"agents-provenance.test.ts",
		"agents-recovery-host.test.ts",
		"agents-repository-policy.test.ts",
		"agents-role-definitions.test.ts",
		"agents-routing.test.ts",
		"agents-runner.test.ts",
		"agents-session-ui.test.ts",
		"agents-session-view.test.ts",
		"agents-shared-writes.test.ts",
		"agents-worker-inputs.test.ts",
		"agents-worker-tools.test.ts",
		"async-bash.test.ts",
		"bun-toolchain.test.ts",
		"duration-timer.test.ts",
		"export-agent-usage.test.ts",
		"installed-agents-probe.test.ts",
		"installed-tasklist-probe.test.ts",
		"multi-skill-mentions.test.ts",
		"notices-coload.test.ts",
		"package.test.ts",
		"publish-local-package.test.ts",
		"session-cost-report.test.ts",
		"tasklist-host.test.ts",
		"tasklist.test.ts",
		"test-lane-inventory.test.ts",
	],
	"host-required": [
		"agent-bark-installed-host.test.ts",
		"agents-git-read-host.test.ts",
		"agents-native-continuation.test.ts",
		"agents-native-evolution.test.ts",
		"agents-stream-host.test.ts",
		"async-bash-host.test.ts",
		"notices-installed-host.test.ts",
		"tasklist-installed-host.test.ts",
	],
	"ui-required": [
		"agents-cc-tui.test.ts",
		"multi-skill-mentions-installed.test.ts",
		"tasklist-progress-tui.test.ts",
		"work-timing-tui.test.ts",
	],
};

export function inventoryProblems(
	discovered = readdirSync(new URL("../tests/", import.meta.url)).filter(name => name.endsWith(".test.ts")),
	groups: Record<string, readonly string[]> = lanes,
): string[] {
	const problems: string[] = [];
	const remaining = new Set(discovered);
	const assigned = new Map<string, string>();
	for (const [lane, files] of Object.entries(groups)) {
		for (const file of files) {
			const prior = assigned.get(file);
			if (prior !== undefined) {
				problems.push(`duplicate assignment: ${file} (${prior}, ${lane})`);
				continue;
			}
			assigned.set(file, lane);
			if (!remaining.delete(file)) problems.push(`missing file: ${file}`);
		}
	}
	for (const file of remaining) problems.push(`unassigned: ${file}`);
	return problems;
}

export function filesForLane(lane: string | undefined): string[] | undefined {
	switch (lane) {
		case "host-optional":
			return [...lanes["host-required"], ...lanes["ui-required"]].sort();
		case "fast":
		case "isolated":
		case "host-required":
		case "ui-required":
			return lanes[lane];
	}
}
