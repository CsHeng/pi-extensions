import { HARD_LIMITS } from "./contracts.ts";

const FIELDS = new Set(["type", "toolCallId", "toolName", "parentToolCallId", "isError", "message"]);
const SUPPORTED = new Set(["tool_execution_update", "tool_execution_end", "message_start", "message_end", "turn_end", "agent_end"]);
type Container = { kind: "object" | "array"; state: string; scope: "root" | "message" | "skip"; key?: string | undefined; seen: Set<string> };

/** Syntax-check a large record without packing skipped strings, arrays or objects.
 * Only lifecycle fields survive; optional raw output is deliberately omitted.
 * The ordinary-size path still uses JSON.parse. Limits apply to depth and selected
 * tokens, not payload size or entry count. Duplicate selected fields fail closed.
 */
export class ProtocolFrame {
	private stack: Container[] = [];
	private rootState = "value";
	private mode: "idle" | "string" | "number" | "literal" = "idle";
	private token = "";
	private capture = false;
	private tokenOverflow = false;
	private keyToken = false;
	private escaped = false;
	private unicodeLeft = 0;
	private numberState = "";
	private literal = "";
	private literalIndex = 0;
	private invalid = false;
	private readonly event: Record<string, unknown> = {};
	private readonly message: Record<string, unknown> = {};

	push(input: string, start = 0, end = input.length): void {
		if (this.invalid) return;
		for (let i = start; i < end && !this.invalid; i += 1) {
			const c = input[i]!;
			if (this.mode === "string") { this.stringChar(c); continue; }
			if (this.mode === "literal") {
				if (c !== this.literal[this.literalIndex++]) { this.invalid = true; continue; }
				if (this.literalIndex === this.literal.length) { this.mode = "idle"; this.value(JSON.parse(this.literal)); }
				continue;
			}
			if (this.mode === "number") {
				if (this.numberChar(c)) continue;
				if (!["zero", "integer", "fraction", "exponentDigits"].includes(this.numberState)) { this.invalid = true; continue; }
				this.mode = "idle";
				this.value(undefined);
				// The delimiter still belongs to the enclosing container.
			}
			if (/^[\x20\t\r\n]$/.test(c)) continue;
			const frame = this.stack.at(-1);
			const state = frame?.state ?? this.rootState;
			if (state === "key" || state === "keyOrEnd") {
				if (c === '"') this.beginString(true);
				else if (c === "}" && state === "keyOrEnd") this.close("object");
				else this.invalid = true;
			} else if (state === "colon") {
				if (c === ":") frame!.state = "value";
				else this.invalid = true;
			} else if (state === "commaOrEnd") {
				if (c === ",") frame!.state = frame!.kind === "object" ? "key" : "value";
				else if (c === "}" || c === "]") this.close(c === "}" ? "object" : "array");
				else this.invalid = true;
			} else if (state === "value" || state === "valueOrEnd") {
				if (c === "]" && state === "valueOrEnd") this.close("array");
				else if (c === "{" || c === "[") {
					const scope = !frame ? "root" : frame.scope === "root" && frame.key === "message" && c === "{" ? "message" : "skip";
					this.value(scope === "message" ? this.message : undefined);
					if (this.stack.length >= 64) { this.invalid = true; continue; }
					this.stack.push({ kind: c === "{" ? "object" : "array", state: c === "{" ? "keyOrEnd" : "valueOrEnd", scope, seen: new Set() });
				} else if (c === '"') this.beginString(false);
				else if (c === "t" || c === "f" || c === "n") {
					this.mode = "literal"; this.literal = c === "t" ? "true" : c === "f" ? "false" : "null"; this.literalIndex = 1;
				} else if (c === "-" || /[0-9]/.test(c)) {
					this.mode = "number"; this.numberState = c === "-" ? "sign" : c === "0" ? "zero" : "integer";
				} else this.invalid = true;
			} else this.invalid = true;
		}
	}

	finish(): Record<string, unknown> | undefined {
		if (this.invalid || this.mode !== "idle" || this.stack.length || this.rootState !== "done") return undefined;
		if (!SUPPORTED.has(this.event.type as string)) return undefined;
		if (this.event.type === "message_start" || this.event.type === "message_end") {
			if (this.message.role !== "toolResult") return undefined;
		}
		if (this.event.type === "tool_execution_end") {
			if (typeof this.event.toolCallId !== "string" || !this.event.toolCallId || Buffer.byteLength(this.event.toolCallId) > HARD_LIMITS.maxCallIdBytes) return undefined;
		}
		for (const key of ["toolCallId", "toolName", "parentToolCallId"]) {
			const value = this.event[key];
			if (typeof value === "string" && Buffer.byteLength(value) > HARD_LIMITS.maxCallIdBytes) delete this.event[key];
		}
		return this.event;
	}

	private selected(frame = this.stack.at(-1)): boolean {
		return !!frame && (frame.scope === "root" && FIELDS.has(frame.key ?? "") || frame.scope === "message" && frame.key === "role");
	}

	private beginString(key: boolean): void {
		this.mode = "string"; this.keyToken = key;
		this.capture = key ? this.stack.at(-1)?.scope !== "skip" : this.selected();
		this.token = ""; this.tokenOverflow = false; this.escaped = false; this.unicodeLeft = 0;
	}

	private stringChar(c: string): void {
		if (!this.escaped && !this.unicodeLeft && c === '"') {
			this.mode = "idle";
			let value: string | undefined;
			if (this.capture && !this.tokenOverflow) {
				try { value = JSON.parse(`"${this.token}"`) as string; } catch { this.invalid = true; return; }
			}
			if (this.keyToken) {
				const frame = this.stack.at(-1)!;
				frame.key = value;
				if (this.selected(frame)) {
					if (frame.seen.has(value!)) this.invalid = true;
					frame.seen.add(value!);
				}
				frame.state = "colon";
			} else {
				// Required type, role and end identity are checked at finish;
				// unrepresentable optional observations are simply absent.
				this.value(value);
			}
			return;
		}
		if (this.capture && !this.tokenOverflow) {
			if (this.token.length >= (this.keyToken ? 128 : HARD_LIMITS.maxCallIdBytes * 6)) { this.tokenOverflow = true; this.token = ""; }
			else this.token += c;
		}
		if (this.unicodeLeft) {
			if (!/[0-9a-fA-F]/.test(c)) this.invalid = true;
			this.unicodeLeft -= 1;
		} else if (this.escaped) {
			this.escaped = false;
			if (c === "u") this.unicodeLeft = 4;
			else if (!'"\\/bfnrt'.includes(c)) this.invalid = true;
		} else if (c === "\\") this.escaped = true;
		else if (c.charCodeAt(0) < 32) this.invalid = true;
	}

	private value(value: unknown): void {
		const frame = this.stack.at(-1);
		if (!frame) { this.rootState = "done"; return; }
		if (this.selected(frame)) {
			const target = frame.scope === "root" ? this.event : this.message;
			target[frame.key!] = value;
		}
		frame.state = "commaOrEnd";
	}

	private close(kind: Container["kind"]): void {
		if (this.stack.at(-1)?.kind !== kind) this.invalid = true;
		else this.stack.pop();
	}

	private numberChar(c: string): boolean {
		const digit = /[0-9]/.test(c);
		let next: string | undefined;
		switch (this.numberState) {
			case "sign": if (digit) next = c === "0" ? "zero" : "integer"; break;
			case "integer": if (digit) next = "integer"; else if (c === ".") next = "point"; else if (/[eE]/.test(c)) next = "exponent"; break;
			case "zero": if (c === ".") next = "point"; else if (/[eE]/.test(c)) next = "exponent"; break;
			case "point": if (digit) next = "fraction"; break;
			case "fraction": if (digit) next = "fraction"; else if (/[eE]/.test(c)) next = "exponent"; break;
			case "exponent": if (c === "+" || c === "-") next = "exponentSign"; else if (digit) next = "exponentDigits"; break;
			case "exponentSign": if (digit) next = "exponentDigits"; break;
			case "exponentDigits": if (digit) next = "exponentDigits"; break;
		}
		if (!next) return false;
		this.numberState = next; return true;
	}
}
