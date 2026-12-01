import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { JsonlProtocolParser } from "../extensions/agents/protocol.ts";
import { nativeLines } from "../extensions/agents/native-lines.ts";
import { installedHostEnvironment } from "../scripts/installed-host-env.ts";
const exec = promisify(execFile);
const hostEnv = installedHostEnvironment();

for (const mode of ["aggregate", "retry"]) test(`installed host ${mode} completes from final message and actual execution evidence`, async (t) => {
	try { await exec("pi", ["--version"], { env: hostEnv, timeout: 5000 }); } catch { t.skip("installed Pi unavailable; no installation performed"); return; }
	const base = await mkdtemp(join(tmpdir(), "stream-host-"));
	t.after(() => rm(base, { recursive: true, force: true }));
	const agent = join(base, "agent"); await mkdir(agent);
	await writeFile(join(agent, "settings.json"), JSON.stringify({ retry: { enabled: true, maxRetries: 2, baseDelayMs: 1 }, compaction: { enabled: false } }));
	const launched = exec("pi", ["--mode", "json", "-p", "--session", join(base, "native.jsonl"), "--no-extensions", "-e", new URL("fixtures/agents-stream-host.ts", import.meta.url).pathname, "--no-skills", "--no-context-files", "--no-prompt-templates", "--no-approve", "--model", "stream-fixture/fixture", "--thinking", "off", "--", "offline fixture"], { cwd: base, timeout: 30_000, maxBuffer: 16 * 1024 * 1024, env: { PATH: hostEnv.PATH, HOME: base, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1", STREAM_FIXTURE_MODE: mode } });
	launched.child.stdin?.end();
	const { stdout } = await launched;
	const lines = stdout.trim().split("\n");
	const events = lines.map(line => JSON.parse(line));
	if (mode === "aggregate") assert.ok(lines.some(line => Buffer.byteLength(line) > 1024 * 1024 && JSON.parse(line).type === "agent_end"));
	else {
		assert.ok(events.some(event => event.type === "message_end" && event.message?.stopReason === "error" && event.message.content.some((part: any) => part.type === "toolCall")));
		assert.equal(events.filter(event => event.type === "tool_execution_start").length, 0);
	}
	const parser = new JsonlProtocolParser();
	for (let offset = 0; offset < stdout.length; offset += 8192) parser.push(stdout.slice(offset, offset + 8192));
	const result = parser.finish();
	assert.equal(result.reportComplete, true, JSON.stringify(result));
	assert.equal(result.output, "complete synthetic report");
	assert.ok(result.usage.turns > 0);
	assert.ok((await readFile(join(base, "native.jsonl"), "utf8")).endsWith("\n"));
	const withoutSettlement = new JsonlProtocolParser();
	withoutSettlement.push(events.filter(event => event.type !== "agent_settled").map(event => JSON.stringify(event)).join("\n") + "\n");
	assert.equal(withoutSettlement.finish().reportComplete, false);
});

for (const mode of ["small", "large", "nested-small", "nested-large", "repeated", "native-limit"]) test(`real host worker output ${mode} preserves wire evidence`, async t => {
	let version: string;
	try { version = (await exec("pi", ["--version"], { env: hostEnv, timeout: 5000 })).stdout.trim(); } catch { t.skip("installed Pi unavailable; no installation performed"); return; }
	t.diagnostic(`Pi ${version}`);
	const base = await mkdtemp(join(tmpdir(), "report-host-"));
	t.after(() => rm(base, { recursive: true, force: true }));
	const cwd = join(base, "source"), agent = join(base, "agent"), native = join(base, "native.jsonl");
	await mkdir(cwd); await mkdir(agent);
	await writeFile(join(agent, "settings.json"), JSON.stringify({ compaction: { enabled: false } }));
	const nested = mode.startsWith("nested") || mode === "native-limit";
	const launched = exec("pi", ["--mode", "json", "-p", "--session", native, "--no-extensions", "-e", new URL("fixtures/agents-report-host.ts", import.meta.url).pathname, ...(nested ? ["-e", "builtin:codemode", "--tools", "+codemode"] : []), "--no-skills", "--no-context-files", "--no-prompt-templates", "--no-approve", "--model", "stream-fixture/fixture", "--thinking", "off", "--", "offline report fixture"], { cwd, timeout: 30_000, maxBuffer: 40 * 1024 * 1024, env: { PATH: hostEnv.PATH, HOME: base, TMPDIR: base, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1", STREAM_FIXTURE_MODE: mode } });
	launched.child.stdin?.end();
	const { stdout } = await launched;
	const lines = stdout.trimEnd().split("\n"), events = lines.map(line => JSON.parse(line));
	const parser = new JsonlProtocolParser();
	for (let offset = 0; offset < stdout.length; offset += 8192) parser.push(stdout.slice(offset, offset + 8192));
	const result = parser.finish();
	assert.equal(result.reportComplete, true, JSON.stringify(result));
	assert.match(result.output, /^complete large report/);
	assert.equal(result.usage.turns, 2, "only assistant message_end contributes usage");
	assert.equal(result.stopReason, "stop");
	const ends = events.filter(event => event.type === "tool_execution_end");
	assert.ok(ends.every(event => !event.isError), "every real host tool call succeeded");
	if (!nested && mode !== "repeated") {
		const structured = ends.find(event => event.toolName === "bash")?.result.structuredContent;
		assert.equal(structured?.exit_code, 0);
		assert.equal(structured?.truncated, mode !== "small");
		assert.match(result.output, new RegExp(`bytes=${mode === "small" ? 3000 : 2200057}$`));
	}
	if (mode === "large" || mode === "nested-large") assert.ok(lines.some(line => Buffer.byteLength(line) > 1024 * 1024 && JSON.parse(line).type === "tool_execution_end"));
	if (mode.startsWith("nested")) {
		const nestedEnd = ends.find(event => event.toolName === "bash");
		const outer = ends.find(event => event.toolName === "codemode");
		assert.equal(nestedEnd?.parentToolCallId, outer?.toolCallId, "inner call retains its exact outer identity");
		assert.equal(nestedEnd?.result.structuredContent.exit_code, 0);
		assert.equal(nestedEnd?.result.structuredContent.truncated, mode === "nested-large");
		const receipt = outer?.result.content.map((part: any) => part.text ?? "").join("") ?? "";
		assert.match(receipt, /"exit_code"\s*:\s*0/);
		assert.match(receipt, new RegExp(`"truncated"\\s*:\\s*${mode === "nested-large"}`));
		assert.match(receipt, new RegExp(`"bytesRead"\\s*:\\s*${mode === "nested-large" ? 2200057 : "null"}`));
		if (mode === "nested-small") {
			const bytes = Buffer.byteLength(JSON.stringify(outer));
			assert.ok(bytes > 550000 && bytes < 1024 * 1024, "substantial below-limit codemode control");
		}
	}
	if (mode === "repeated") {
		assert.equal(ends.length, 2);
		assert.ok(ends.every(event => Buffer.byteLength(JSON.stringify(event)) < 1024 * 1024));
		assert.ok(lines.some(line => Buffer.byteLength(line) > 1024 * 1024 && JSON.parse(line).type === "turn_end"));
	}
	const file = await open(native, "r");
	try {
		const readNative = async () => { for await (const _entry of nativeLines(file)) { /* admission independently validates every native line */ } };
		if (mode === "native-limit") await assert.rejects(readNative(), { code: "managed_native_limit" });
		else await readNative();
	} finally { await file.close(); }
});
