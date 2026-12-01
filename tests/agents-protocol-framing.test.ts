import assert from "node:assert/strict";
import test from "node:test";
import { JsonlProtocolParser } from "../extensions/agents/protocol.ts";
import { ProtocolFrame } from "../extensions/agents/protocol-frame.ts";
import { HARD_LIMITS } from "../extensions/agents/contracts.ts";

const big = "x".repeat(HARD_LIMITS.maxProtocolLineBytes + 1);
const line = (event: unknown) => JSON.stringify(event) + "\n";
const answer = line({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "actual answer" }], stopReason: "stop", usage: { input: 2, output: 3 } } });
const settled = line({ type: "agent_settled", aborted: false });
const start = (id: string, parentToolCallId?: string) => line({ type: "tool_execution_start", toolCallId: id, toolName: "bash", parentToolCallId });
function feed(parser: JsonlProtocolParser, input: string, size: number) {
	for (let i = 0; i < input.length; i += size) parser.push(input.slice(i, i + size));
}
function projected(input: string, size = 8192) {
	const frame = new ProtocolFrame();
	for (let i = 0; i < input.length; i += size) frame.push(input.slice(i, i + size));
	return frame.finish();
}

test("oversized result families preserve exact nested calls, error observation, and assistant-only usage", () => {
	for (const chunkSize of [4093, 10_000_000]) {
		const parser = new JsonlProtocolParser();
		parser.push(start("outer") + start("nested", "outer"));
		const events = [
			{ type: "tool_execution_update", toolCallId: "nested", toolName: "bash", parentToolCallId: "outer", partialResult: { content: [{ type: "text", text: big + " --token never-expose" }] } },
			{ type: "tool_execution_end", toolCallId: "nested", toolName: "bash", parentToolCallId: "outer", isError: true, result: big },
			{ type: "tool_execution_end", toolCallId: "outer", toolName: "bash", isError: false, result: big },
			{ type: "message_start", message: { role: "toolResult", content: big } },
			{ type: "message_end", message: { role: "toolResult", content: big, usage: { input: 9999 } } },
			{ type: "turn_end", toolResults: [big] },
		];
		feed(parser, events.map(line).join(""), chunkSize);
		assert.deepEqual(parser.snapshot().activeTools, []);
		assert.equal(parser.snapshot().calls?.find((call) => call.id === "nested")?.parentId, "outer");
		assert.equal(parser.snapshot().calls?.find((call) => call.id === "nested")?.status, "failed");
		assert.equal(parser.snapshot().calls?.find((call) => call.id === "outer")?.status, "succeeded");
		assert.equal(parser.snapshot().calls?.every((call) => call.truncated && call.tail === ""), true);
		assert.equal(parser.snapshot().errorCount, 1);
		assert.doesNotMatch(JSON.stringify(parser.snapshot()), /never-expose/);
		parser.push(answer);
		feed(parser, line({ type: "agent_end", messages: [big], message: { role: "assistant", content: "substitute" } }) + settled, chunkSize);
		const result = parser.finish();
		assert.equal(result.reportComplete, true);
		assert.equal(result.output, "actual answer");
		assert.equal(result.messageCount, 1);
		assert.equal(result.usage.input, 2);
	}
});

test("oversized tool completion is applied only after validated LF", () => {
	const parser = new JsonlProtocolParser();
	parser.push(start("required"));
	feed(parser, line({ type: "tool_execution_end", toolCallId: "required", result: big, isError: false }).slice(0, -1), 8192);
	assert.deepEqual(parser.snapshot().activeTools, ["bash"]);
	assert.equal(parser.snapshot().latestEventType, "tool_execution_start");
	parser.push("\n" + answer + settled);
	assert.equal(parser.finish().reportComplete, true);
});

test("oversized updates and aggregates supply no end, answer, or settlement", () => {
	for (const type of ["tool_execution_update", "turn_end", "agent_end"]) {
		const parser = new JsonlProtocolParser();
		parser.push(start("required"));
		feed(parser, line({ type, toolCallId: "required", partialResult: big, result: big, messages: [big] }), 8192);
		parser.push(answer + settled);
		assert.equal(parser.finish().reportComplete, false);
		assert.deepEqual(parser.snapshot().activeTools, ["bash"]);
	}
	const parser = new JsonlProtocolParser();
	parser.push(line({ type: "agent_end", messages: [big, JSON.parse(answer)] }) + settled);
	assert.equal(parser.finish().reportComplete, false);
});

test("wrong IDs and nested lookalike fields cannot close an actual call", () => {
	for (const fields of [
		{ toolCallId: "other" },
		{ nested: { toolCallId: "required" } },
		{ toolCallId: "required" + "x".repeat(HARD_LIMITS.maxCallIdBytes) },
	]) {
		const parser = new JsonlProtocolParser();
		parser.push(start("required"));
		parser.push(line({ type: "tool_execution_end", result: big, ...fields }) + answer + settled);
		assert.equal(parser.finish().reportComplete, false);
		assert.deepEqual(parser.snapshot().activeTools, ["bash"]);
	}
});

test("large prefix impostors, duplicate discriminants and IDs, and broken tails fail permanently", () => {
	const invalid = [
		`{"type":"agent_end","messages":["${big}"],}`,
		`{"type":"tool_execution_end","toolCallId":"required","result":"${big}",}`,
		`{"type":"agent_end","messages":["${big}"],"type":"turn_end"}`,
		`{"type":"tool_execution_end","toolCallId":"required","result":"${big}","toolCallId":"other"}`,
		`{"type":"message_end","message":{"role":"toolResult","content":"${big}","role":"assistant"}}`,
		`{"type":"tool_execution_end","toolCallId":"required","result":"${big}","isError":false,"isError":true}`,
		`{"type":"tool_execution_end","toolCallId":"required","result":"${big}","type":"agent_end"}`,
	];
	for (const record of invalid) {
		for (const size of [8191, 10_000_000]) {
			const parser = new JsonlProtocolParser();
			parser.push(start("required"));
			feed(parser, record + "\n", size);
			assert.deepEqual(parser.snapshot().activeTools, ["bash"]);
			assert.equal(parser.snapshot().latestEventType, "tool_execution_start");
			assert.equal(parser.snapshot().agentEndObserved, false);
			assert.equal(parser.snapshot().errorCount, 0);
			parser.push(line({ type: "tool_execution_end", toolCallId: "required", isError: false }) + answer + settled);
			assert.equal(parser.finish().reportComplete, false);
		}
	}
});

test("fragmented UTF-8 and escaped identity retain the exact decoded ID", () => {
	const id = "nested-雪-😀-\"-\\";
	const parser = new JsonlProtocolParser();
	parser.push(start(id));
	const wire = Buffer.from(line({ type: "tool_execution_end", toolCallId: id, result: big + "雪😀", isError: false }) + answer + settled);
	for (let at = 0; at < wire.length; at += 31) parser.pushBytes(wire.subarray(at, at + 31));
	assert.equal(parser.finish().reportComplete, true);
	assert.equal(parser.snapshot().calls?.[0]?.id, id);
});

test("UTF-8 byte admission stays exact below the code-unit ceiling and across split pairs", () => {
	const prefix = '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"';
	const suffix = '"}],"stopReason":"stop"}}';
	const leading = "x".repeat(8191 - prefix.length);
	const remaining = HARD_LIMITS.maxProtocolLineBytes - Buffer.byteLength(prefix + leading + "😀" + suffix);
	const record = prefix + leading + "😀" + "y".repeat(remaining) + suffix;
	assert.equal(Buffer.byteLength(record), HARD_LIMITS.maxProtocolLineBytes);
	for (const size of [8192, 4096, record.length + 1]) {
		const parser = new JsonlProtocolParser();
		feed(parser, record + "\n" + settled, size);
		assert.equal(parser.finish().reportComplete, true);
	}
	const oversizedAssistant = record.slice(0, -suffix.length) + "雪" + suffix;
	assert.ok(oversizedAssistant.length < HARD_LIMITS.maxProtocolLineBytes);
	const essential = new JsonlProtocolParser(); essential.push(oversizedAssistant + "\n" + settled);
	assert.equal(essential.finish().reportComplete, false);
	const aggregate = line({ type: "agent_end", messages: ["😀".repeat(HARD_LIMITS.maxProtocolLineBytes / 4)] });
	assert.ok(aggregate.length < HARD_LIMITS.maxProtocolLineBytes);
	assert.ok(Buffer.byteLength(aggregate) > HARD_LIMITS.maxProtocolLineBytes);
	const projected = new JsonlProtocolParser(); projected.push(answer + aggregate + settled);
	assert.equal(projected.finish().reportComplete, true);
});

test("skipped bodies retain strict JSON syntax across every escape and token boundary", () => {
	const values = [null, true, false, -123.45e-10, 0, 1e30, "雪😀\\\"\\\\\\b\\f\\n\\r\\t", { nested: [1, false, {}, []], role: "assistant", toolCallId: "lookalike" }];
	for (const value of values) {
		const record = JSON.stringify({ type: "agent_end", ignored: value });
		assert.equal(projected(record, 1)?.type, "agent_end");
	}
	for (const token of [String.raw`"\uZZZZ"`, String.raw`"\q"`, '"unescaped\nnewline"', "00", "+1", "1.", "1e+", "tru", "falsee", "[1,]", '{"a":1,}']) {
		assert.equal(projected(`{"type":"agent_end","ignored":${token}}`, 1), undefined, token);
	}
	assert.equal(projected(String.raw`{"type":"agent_end","t\u0079pe":"agent_end"}`, 1), undefined);
	assert.deepEqual(projected('{"type":"agent_end","role":"ignored","role":"also ignored"}', 1), { type: "agent_end" });
});

test("invalid UTF-8 discards its whole frame without losing later coalesced evidence", () => {
	for (const invalid of [[0xff], [0xc0, 0x80], [0xed, 0xa0, 0x80], [0xf4, 0x90, 0x80, 0x80], [0xe2, 0x28, 0xa1], [0xe2]]) {
		for (const size of [17, 10_000_000]) {
			const parser = new JsonlProtocolParser();
			parser.pushBytes(Buffer.from(start("id-�")));
			const wire = Buffer.concat([
				Buffer.from('{"type":"tool_execution_end","toolCallId":"id-'),
				Buffer.from(invalid),
				Buffer.from(`","result":"${big}","isError":false}\n`),
			]);
			for (let at = 0; at < wire.length; at += size) parser.pushBytes(wire.subarray(at, at + size));
			assert.deepEqual(parser.snapshot().activeTools, ["bash"]);
			assert.equal(parser.snapshot().calls?.[0]?.status, "running");
			parser.pushBytes(Buffer.from(answer + settled));
			const result = parser.finish();
			assert.equal(result.reportComplete, false);
			assert.equal(result.malformedLines, 1);
			assert.equal(result.output, "actual answer");
			assert.equal(result.usage.output, 3);
		}
	}
	const parser = new JsonlProtocolParser();
	const invalidTail = Buffer.concat([Buffer.from('{"type":"agent_end","messages":["' + big + '"],"ignored":"'), Buffer.from([0xff]), Buffer.from('"}\n')]);
	parser.pushBytes(Buffer.concat([invalidTail, Buffer.from(answer + settled)]));
	assert.equal(parser.snapshot().agentEndObserved, false);
	const result = parser.finish();
	assert.equal(result.reportComplete, false);
	assert.equal(result.output, "actual answer");
});

test("unfinished UTF-8 at LF or EOF invalidates framing and retained ingress stays bounded", () => {
	for (const ending of [Buffer.from([0xe2, 10]), Buffer.from([0xf0, 0x9f])]) {
		const parser = new JsonlProtocolParser();
		parser.pushBytes(Buffer.from(answer + settled));
		parser.pushBytes(ending);
		const result = parser.finish();
		assert.equal(result.reportComplete, false);
		assert.equal(result.malformedLines, 1);
		assert.equal(result.output, "actual answer");
	}
	const parser = new JsonlProtocolParser();
	parser.pushBytes(Buffer.from([0xff]));
	for (let n = 0; n < 50; n++) {
		parser.pushBytes(Buffer.alloc(100_000, 120));
		assert.ok(JSON.stringify(parser).length < 5000);
	}
	parser.pushBytes(Buffer.from("\n" + answer + settled));
	assert.equal(parser.finish().output, "actual answer");
});

test("oversized optional observations omit unusable identities without invalidating completion", () => {
	for (const toolCallId of [undefined, "", 42, big]) {
		const parser = new JsonlProtocolParser();
		parser.push(line({ type: "tool_execution_update", toolCallId, toolName: "bash", partialResult: big }));
		assert.equal(parser.snapshot().latestEventType, "tool_execution_update");
		assert.deepEqual(parser.snapshot().activeTools, []);
		assert.deepEqual(parser.snapshot().calls, []);
		parser.push(answer + settled);
		assert.equal(parser.finish().reportComplete, true);
	}
	for (const parentToolCallId of ["p".repeat(HARD_LIMITS.maxCallIdBytes + 1), big]) {
		const parser = new JsonlProtocolParser(); parser.push(start("required"));
		parser.push(line({ type: "tool_execution_end", toolCallId: "required", parentToolCallId, toolName: big, result: big, isError: false }) + answer + settled);
		assert.equal(parser.finish().reportComplete, true);
		assert.equal(parser.snapshot().calls?.[0]?.parentId, undefined);
		assert.equal(parser.snapshot().calls?.[0]?.status, "succeeded");
	}
	assert.equal(projected(line({ type: big })), undefined);
	assert.equal(projected(line({ type: "message_end", message: { role: big } })), undefined);
});

test("bounded decoder state ignores growing strings, entries, keys and numeric tokens", () => {
	for (const count of [10, 1000, 100_000]) {
		const frame = new ProtocolFrame();
		frame.push('{"type":"agent_end","messages":[');
		for (let n = 0; n < count; n++) {
			frame.push((n ? "," : "") + '{"ignored":"' + "x".repeat(30) + '","number":123.5e+10}');
			if (n % 1000 === 0) assert.ok(JSON.stringify(frame).length < 2000);
		}
		frame.push("]}");
		assert.equal(frame.finish()?.type, "agent_end");
		assert.ok(JSON.stringify(frame).length < 2000);
	}
	for (const [prefix, chunk, suffix] of [
		['{"type":"agent_end","ignored":"', "x".repeat(100_000), '"}'],
		['{"type":"agent_end","', "x".repeat(100_000), '":null}'],
		['{"type":"agent_end","ignored":1', "0".repeat(100_000), '}'],
	]) {
		const frame = new ProtocolFrame(); frame.push(prefix!);
		for (let n = 0; n < 50; n++) {
			frame.push(chunk!);
			assert.ok(JSON.stringify(frame).length < 2000, "state stays bounded while the token is open");
		}
		frame.push(suffix!);
		assert.equal(frame.finish()?.type, "agent_end");
	}
	assert.equal(projected(`{"type":"agent_end","${big}":"${big}","n":1${"0".repeat(100_000)}}`)?.type, "agent_end");
	assert.equal(projected(`{"type":"agent_end","deep":${"[".repeat(65)}0${"]".repeat(65)}}`), undefined);
	assert.equal(projected(`{"type":"tool_execution_end","toolCallId":"${big}"}`), undefined);
	assert.equal(projected('{"type":"agent_end","x":[true,false,null,-0,0.2,1e2,1E-2,{},[]]}', 1)?.type, "agent_end");
});
