import assert from "node:assert/strict";
import test from "node:test";
import { Check } from "typebox/value";
import {
	CHILD_ACTIVITY_PHASES,
	CHILD_CAPABILITY_MANIFEST_VERSION,
	HARD_LIMITS,
	PROFILE_FALLBACKS,
	ROLE_NAMES,
	ROUTE_SELECTION_SOURCES,
	STABLE_TASK_ERROR_CODES,
	AgentTaskSchema,
	TASK_EXECUTION_PHASES,
	TELEMETRY_SCHEMA_VERSION,
	TELEMETRY_SCHEMA_VERSION_V2,
	TELEMETRY_SCHEMA_VERSION_V3,
	THINKING_LEVELS,
	isSafePathGrammar,
	truncateUtf8,
} from "../extensions/agents/contracts.ts";
import { ROLES } from "../extensions/agents/roles.ts";
import { InvokeAgentSchema } from "../extensions/agents/peer-tools.ts";
import { AgentSessionToolSchema } from "../extensions/agents/session-contracts.ts";

test("agent roles have fixed least-authority tool sets", () => {
	assert.deepEqual(ROLE_NAMES, ["explorer", "reviewer", "worker"]);
	assert.deepEqual(ROLES.explorer.tools, ["read", "grep", "find", "ls", "git_read", "bash"]);
	assert.deepEqual(ROLES.reviewer.tools, ["read", "grep", "find", "ls", "git_read", "bash"]);
	assert.ok(ROLES.worker.tools.includes("bash"));
	assert.ok(ROLES.worker.tools.includes("edit"));
	for (const role of Object.values(ROLES)) {
		assert.equal("name" in role, false);
		assert.equal("canWrite" in role, false);
		assert.equal(role.tools.includes("bash"), true);
		assert.equal(typeof role.systemPrompt, "string");
		assert.ok(role.systemPrompt.trim().length > 0);
	}
});

test("model-facing string choices serialize as provider-compatible enums", () => {
	const properties = (InvokeAgentSchema as unknown as {
		properties: Record<string, { enum?: unknown; anyOf?: unknown; pattern?: string }>;
	}).properties;
	assert.equal(properties.role?.enum, undefined);
	assert.match("custom-role", new RegExp(properties.role!.pattern!));
	assert.deepEqual(properties.executionProfile?.enum, ["fast", "balanced", "deep"]);
	assert.deepEqual(properties.thinkingProfile?.enum, ["light", "standard", "deep"]);
	assert.deepEqual(properties.thinking?.enum, THINKING_LEVELS);
	assert.equal(properties.role?.anyOf, undefined);
});

test("task schema preserves old task shapes and accepts exact ephemeral overrides", () => {
	const valid = {
		id: "scan",
		role: "explorer",
		objective: "Find evidence",
		access: [{ permission: "read", scope: "/tmp/src" }],
		executionProfile: "fast",
		thinkingProfile: "light",
	};
	const createRequest = (tasks: unknown[]) => ({ action: "create", tasks });
	assert.equal(Check(AgentTaskSchema, valid), true);
	assert.equal(Check(AgentTaskSchema, {
		id: "write",
		role: "worker",
		objective: "Apply the bounded change",
		access: [{ permission: "read", scope: "/tmp/scope" }],
		inputs: ["Approved task"],
		dependsOn: ["scan"],
				verification: ["focused test"],
		resourceLocks: ["src/file.ts"],
		executionProfile: "balanced",
		thinkingProfile: "standard",
	}), true);
	assert.equal(Check(AgentSessionToolSchema, { ...createRequest([valid]), model: "some-model" }), false);
	assert.equal(Check(AgentTaskSchema, { ...valid, model: "provider/model" }), true);
	assert.equal(Check(AgentTaskSchema, { ...valid, model: "" }), false);
	for (const thinking of THINKING_LEVELS) {
		assert.equal(Check(AgentTaskSchema, { ...valid, thinking }), true);
	}
	assert.equal(Check(AgentTaskSchema, { ...valid, cwd: "/tmp" }), false);
	assert.equal(Check(AgentTaskSchema, { ...valid, reasoningProfile: "light" }), false);
	assert.equal(Check(AgentTaskSchema, { ...valid, executionProfile: "extreme" }), false);
	assert.equal(Check(AgentTaskSchema, { ...valid, thinking: "extreme" }), false);
	assert.equal(Check(AgentTaskSchema, { ...valid, model: "provider/model", unknown: true }), false);
	assert.equal(Check(AgentTaskSchema, { ...valid, externalReadRoots: [] }), false);
	assert.equal(Check(AgentTaskSchema, { ...valid, scope: ["."], writePaths: ["a"], repository: "/tmp/repo" }), false);
	assert.equal(Check(AgentSessionToolSchema, createRequest([valid])), true);
	assert.equal(Check(AgentSessionToolSchema, createRequest([])), false);
	assert.equal(Check(AgentSessionToolSchema, createRequest(Array.from({ length: HARD_LIMITS.maxTasks + 1 }, (_, index) => ({
		id: `t${index}`,
		role: "explorer",
		objective: "x",
		access: [{ permission: "read", scope: "/tmp/scope" }],
	})))), false);
});

test("model-facing capability fields retain descriptions without freezing prose", () => {
	const taskProperties = (AgentTaskSchema as unknown as {
		properties: Record<string, { description?: string }>;
	}).properties;
	const toolProperties = (AgentSessionToolSchema as unknown as {
		properties: Record<string, { description?: string }>;
	}).properties;
	for (const description of [
		toolProperties.tasks?.description,
		taskProperties.dependsOn?.description,
		taskProperties.access?.description,
		taskProperties.model?.description,
		taskProperties.thinking?.description,
	]) {
		assert.equal(typeof description, "string");
		assert.ok((description?.trim().length ?? 0) > 0);
	}
});

test("telemetry wire versions, route attribution, phases and stable errors stay explicit", () => {
	assert.equal(TELEMETRY_SCHEMA_VERSION_V2, 2);
	assert.equal(TELEMETRY_SCHEMA_VERSION_V3, 3);
	assert.equal(TELEMETRY_SCHEMA_VERSION, 4);
	assert.deepEqual(ROUTE_SELECTION_SOURCES, ["role-default", "explicit-task"]);
	assert.deepEqual(PROFILE_FALLBACKS, ["execution-role-default", "thinking-role-default"]);
	assert.deepEqual(STABLE_TASK_ERROR_CODES, [
		"invalid_access",
		"unbounded_scope",
		"non_git_write_unsupported",
		"unsupported_contract",
		"model_not_found",
		"model_unavailable",
		"ambiguous_model",
		"thinking_unavailable",
		"worker_no_changes",
		"incomplete_report",
		"diagnostic_session_unavailable",
		"diagnostic_storage_unavailable",
		"diagnostic_session_limit",
		"child_exit_stalled",
		"repository_root_unavailable",
	]);
	assert.deepEqual(TASK_EXECUTION_PHASES, [
		"queued",
		"workspace-preparation",
		"child-execution",
		"convergence-critical",
		"settled",
	]);
});

test("path grammar and private capability manifests are exact and additive", () => {
	assert.equal(HARD_LIMITS.maxExternalReadRoots, 8);
	assert.equal(HARD_LIMITS.maxPathBytes, 4096);
	assert.equal(CHILD_CAPABILITY_MANIFEST_VERSION, 5);
	assert.equal(isSafePathGrammar("src/file.ts"), true);
	assert.equal(isSafePathGrammar("."), true);
	assert.equal(isSafePathGrammar(""), false);
	assert.equal(isSafePathGrammar("bad\0path"), false);
	assert.equal(isSafePathGrammar("bad\u0001path"), false);
	assert.equal(isSafePathGrammar("bad\u007Fpath"), false);
	assert.equal(isSafePathGrammar("bad\u2028path"), false);
	assert.equal(isSafePathGrammar("bad\u2029path"), false);
	assert.equal(isSafePathGrammar("x".repeat(HARD_LIMITS.maxPathBytes)), true);
	assert.equal(isSafePathGrammar("x".repeat(HARD_LIMITS.maxPathBytes + 1)), false);
});

test("diagnostic and activity contracts are bounded and additive", () => {
	assert.deepEqual(CHILD_ACTIVITY_PHASES, [
		"starting",
		"running",
		"settling",
		"settled-awaiting-exit",
		"closed",
	]);
	assert.equal(HARD_LIMITS.heartbeatMs, 5_000);
	assert.equal(HARD_LIMITS.settledExitGraceMs, 10_000);
	assert.equal(HARD_LIMITS.diagnosticRetentionMs, 30 * 24 * 60 * 60 * 1_000);
	assert.equal(HARD_LIMITS.diagnosticRootBytes, 512 * 1024 * 1024);
	assert.equal(HARD_LIMITS.diagnosticChildBytes, 32 * 1024 * 1024);
	assert.equal(HARD_LIMITS.diagnosticRunBytes, 256 * 1024 * 1024);
	assert.equal(HARD_LIMITS.maxDiagnosticScopes, 20);
	assert.equal(HARD_LIMITS.maxDiagnosticTimelineEntries, 200);
	assert.equal(HARD_LIMITS.maxDiagnosticLineBytes, 1024 * 1024);
	assert.equal(HARD_LIMITS.maxDiagnosticRenderBytes, 64 * 1024);
});

test("UTF-8 truncation preserves complete characters and reports omitted bytes", () => {
	const result = truncateUtf8("a😀b", 5);
	assert.equal(result.text, "a😀");
	assert.equal(result.truncatedBytes, 1);
	assert.deepEqual(truncateUtf8("small", 10), { text: "small", truncatedBytes: 0 });
});
