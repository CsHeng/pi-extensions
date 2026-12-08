import assert from "node:assert/strict";
import test from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { SessionManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	createHostHarness,
	createTrace,
	createTraceObserver,
	waitForTrace,
	type Trace,
} from "./fixtures/host-fixture.ts";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const indexOf = (trace: Trace, event: string, occurrence = 0): number => {
	let seen = 0;
	for (let index = 0; index < trace.entries.length; index += 1) {
		if (trace.entries[index]?.event !== event) continue;
		if (seen === occurrence) return index;
		seen += 1;
	}
	return -1;
};
const countOf = (trace: Trace, event: string): number => trace.entries.filter((entry) => entry.event === event).length;
const detailOf = (trace: Trace, event: string, occurrence = 0): Record<string, unknown> | undefined =>
	trace.entries.filter((entry) => entry.event === event)[occurrence]?.detail;

test("queued steer and follow-up reach the run without a new before_agent_start", async (t) => {
	const trace = createTrace();
	const harness = await createHostHarness({ trace, extensions: [createTraceObserver(trace)] });
	t.after(() => harness.dispose());
	harness.faux.setResponses([
		fauxAssistantMessage(fauxToolCall("bash", { command: "sleep 0.25; echo TOOL_OK" })),
		fauxAssistantMessage("after tool"),
		fauxAssistantMessage("after follow-up"),
	]);
	const first = harness.session.prompt("tool-turn");
	await waitForTrace(trace, (entry) => entry.event === "tool_start");
	await harness.session.prompt("steer-1", { streamingBehavior: "steer" });
	await harness.session.prompt("follow-1", { streamingBehavior: "followUp" });
	await first;
	assert.deepEqual(detailOf(trace, "input", 1), { source: "interactive", text: "steer-1", imageCount: 0, streamingBehavior: "steer" });
	assert.deepEqual(detailOf(trace, "input", 2), { source: "interactive", text: "follow-1", imageCount: 0, streamingBehavior: "followUp" });
	assert.deepEqual(trace.entries.filter(entry => entry.event === "message_start" && entry.detail?.role === "user").map(entry => entry.detail?.preview), ["tool-turn", "steer-1", "follow-1"]);
	assert.equal(countOf(trace, "before_agent_start"), 1);
});

test("input sees raw text and before_agent_start sees the expanded prompt", async (t) => {
	const trace = createTrace();
	const harness = await createHostHarness({
		trace,
		extensions: [createTraceObserver(trace)],
		templates: { "wf-template": "EXPANDED-TEMPLATE-BODY" },
	});
	t.after(() => harness.dispose());
	harness.faux.setResponses([fauxAssistantMessage("expanded")]);

	await harness.session.prompt("/wf-template");

	assert.deepEqual(detailOf(trace, "input"), { source: "interactive", text: "/wf-template", imageCount: 0 });
	assert.deepEqual(detailOf(trace, "before_agent_start"), { messageType: "user", prompt: "EXPANDED-TEMPLATE-BODY" });
});

test("retry settles once after the chain; abort settles without retry", async (t) => {
	const retryTrace = createTrace();
	const retryHarness = await createHostHarness({ trace: retryTrace, extensions: [createTraceObserver(retryTrace)] });
	t.after(() => retryHarness.dispose());
	retryHarness.faux.setResponses([
		fauxAssistantMessage("", { stopReason: "error", errorMessage: "overloaded_error: synthetic transient" }),
		fauxAssistantMessage("recovered"),
	]);
	await retryHarness.session.prompt("retry-me");

	assert.equal(countOf(retryTrace, "agent_end"), 2);
	assert.equal(countOf(retryTrace, "agent_settled"), 1);
	assert.equal(detailOf(retryTrace, "agent_end", 0)?.stopReason, "error");
	assert.equal(detailOf(retryTrace, "agent_end", 1)?.stopReason, "stop");
	assert.equal(retryHarness.faux.state.callCount, 2);
	assert.ok(indexOf(retryTrace, "agent_end", 1) < indexOf(retryTrace, "agent_settled"), "settlement follows the retry chain");

	const abortTrace = createTrace();
	const abortHarness = await createHostHarness({ trace: abortTrace, extensions: [createTraceObserver(abortTrace)], tokensPerSecond: 20 });
	t.after(() => abortHarness.dispose());
	abortHarness.faux.setResponses([fauxAssistantMessage("a long streaming answer that is aborted mid flight")]);
	const running = abortHarness.session.prompt("abort-me");
	await sleep(80);
	await abortHarness.session.abort();
	await running;

	assert.equal(abortHarness.faux.state.callCount, 1);
	assert.equal(countOf(abortTrace, "agent_end"), 1);
	assert.equal(detailOf(abortTrace, "agent_end")?.stopReason, "aborted");
	assert.equal(countOf(abortTrace, "agent_settled"), 1);
});

test("custom entries live on the active branch, replay on reload, and stay out of model context", async (t) => {
	const trace = createTrace();
	let appended = 0;
	const scenario: (pi: ExtensionAPI) => void = (pi) => {
		pi.on("before_agent_start", (event) => {
			if (event.messageType !== "user" || !event.prompt.startsWith("append")) return;
			appended += 1;
			pi.appendEntry("wf-probe", { value: appended });
		});
	};
	const harness = await createHostHarness({ trace, extensions: [createTraceObserver(trace), scenario], realSessionFile: true });
	t.after(() => harness.dispose());
	harness.faux.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);

	await harness.session.prompt("append-1");
	await harness.session.prompt("append-2");
	await sleep(50);

	const branch = harness.session.sessionManager.getBranch();
	assert.deepEqual(
		branch.filter((entry) => entry.type === "custom").map((entry) => entry.customType),
		["wf-probe", "wf-probe"],
	);
	assert.ok(!trace.entries.some((entry) => entry.event === "context" && String(entry.detail?.roles).includes("custom")), "custom entries never enter model context");

	const file = harness.session.sessionFile;
	assert.ok(file);
	const reopened = SessionManager.open(file, harness.sessionDir, harness.workDir);
	assert.deepEqual(
		reopened.getBranch().filter((entry) => entry.type === "custom").map((entry) => entry.customType),
		["wf-probe", "wf-probe"],
	);
	const forked = SessionManager.forkFrom(file, harness.workDir, harness.sessionDir);
	assert.deepEqual(
		forked.getBranch().filter((entry) => entry.type === "custom").map((entry) => entry.customType),
		["wf-probe", "wf-probe"],
	);
});
