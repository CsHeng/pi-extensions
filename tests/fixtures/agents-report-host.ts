import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { mkdir, readFile } from "node:fs/promises";
import { writeSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import { createWorkerTools } from "../../extensions/agents/worker-tools.ts";

/** Real host events and native persistence, with no network provider. */
export default async function reportFixture(pi: ExtensionAPI): Promise<void> {
	const mode = process.env.STREAM_FIXTURE_MODE ?? "small";
	if (!process.env.PI_EXTENSIONS_AGENT_CHILD) {
		const scratch = join(process.env.HOME!, "worker-scratch");
		await mkdir(scratch, { recursive: true });
		const toolkit = await createWorkerTools({ cwd: process.cwd(), scratch });
		for (const tool of toolkit.tools) pi.registerTool(tool);
		pi.on("session_shutdown", () => toolkit.shutdown());
	}
	if (mode === "late-abort") pi.on("agent_end", async (_event, ctx) => { await ctx.abort(); });
	// Fault injection damages a real result-bearing frame only after the private write.
	if (mode === "damaged") pi.on("agent_end", async () => {
		const bytes = Buffer.from('{"type":"agent_end","messages":["' + "x".repeat(1_100_000) + '"],}\n');
		let offset = 0;
		while (offset < bytes.length) {
			try { offset += writeSync(1, bytes, offset, Math.min(8192, bytes.length - offset)); }
			catch (error) { if ((error as NodeJS.ErrnoException).code !== "EAGAIN") throw error; await new Promise(resolve => setTimeout(resolve, 1)); }
		}
	});
	pi.registerTool({ name: "report_bulk", label: "Repeated result", description: "Offline repeated-result fixture", parameters: Type.Object({}), async execute() {
		return { content: [{ type: "text", text: "x".repeat(550000) }], details: {} };
	} });
	let calls = 0;
	const size = mode === "small" ? 3000 : mode === "nested-small" ? 100000 : mode === "repeated" ? 550000 : 2_200_057;
	const command = `node -e 'require("node:fs").writeFileSync("candidate.txt","large-candidate");process.stdout.write("x".repeat(${size}))'`;
	const nested = mode.startsWith("nested") || mode === "native-limit";
	for (const provider of ["stream-fixture", "agent-fixture"]) pi.registerProvider(provider, {
		baseUrl: "https://unused.invalid", api: "stream-fixture", apiKey: "synthetic",
		models: [{ id: "fixture", name: "Fixture", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 10_000_000, maxTokens: 4096 }],
		streamSimple: (_model, context) => {
			const stream = createAssistantMessageEventStream();
			queueMicrotask(async () => {
				const tool = calls++ === 0;
				// Pipe the file bytes through wc during the call; wc on a regular file can use its size instead.
				let code = `const r = await tools.bash({command:${JSON.stringify(command)}}); const s = r.structuredContent ?? r; const p = s.full_output_path ?? r.details?.fullOutputPath; const counted = p ? await tools.bash({command:"cat < " + JSON.stringify(p) + " | wc -c"}) : null; text({exit_code:s.exit_code,truncated:s.truncated,full_output_path:p,bytesRead:counted ? Number((counted.structuredContent ?? counted).output.trim()) : null});`;
				if (mode === "nested-small") code = '// @options: {"max_output_tokens": 200000}\n' + code + '\ntext("x".repeat(550000));';
				if (mode === "native-limit") code = '// @options: {"max_output_tokens": 400000}\ntext("x".repeat(1100000));';
				let answer = "complete large report";
				if (!tool && !nested) {
					const result = context.messages.findLast(item => item.role === "toolResult") as any;
					const path = result?.details?.fullOutputPath;
					answer += `;bytes=${path ? (await readFile(path)).byteLength : mode === "small" ? Buffer.byteLength(result.content.map((part: any) => part.text ?? "").join("")) : -1}`;
				}
				const message: AssistantMessage = {
					role: "assistant", content: tool ? (mode === "repeated" ? [0, 1] : [0]).map(i => ({ type: "toolCall" as const, id: `report-${i}|nested:identity`, name: nested ? "codemode" : mode === "repeated" ? "report_bulk" : "bash", arguments: nested ? { code } : mode === "repeated" ? {} : { command } })) : [{ type: "text", text: answer }],
					api: "stream-fixture", provider, model: "fixture", timestamp: Date.now(), stopReason: tool ? "toolUse" : "stop",
					usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
				};
				stream.push({ type: "done", reason: tool ? "toolUse" : "stop", message }); stream.end();
			});
			return stream;
		},
	});
}
