import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { OUTPUT_MAX_BYTES } from "./policy.ts";
import { inBashScope, type BashExecutionView, type BashScope } from "./execution.ts";

export const JOBS_VIEW_VERSION = 1;
/** Read-only execution history; custom entries never become model context or resumable processes. */
export const JOBS_HISTORY_ENTRY = "async-bash.job";
export const JOBS_VIEW_REQUEST_EVENT = "async-bash.jobs-view.request";
export const JOBS_VIEW_EVENT = "async-bash.jobs-view";
/** Invalidation only; contains no execution payload and prompts an open consumer to requery. */
export const JOBS_VIEW_CHANGED_EVENT = "async-bash.jobs-view.changed";
/** Owner reset or shutdown. Consumers drop cached snapshots and requery after a new bind. */
export const JOBS_VIEW_RESET_EVENT = "async-bash.jobs-view.reset";

const STATUSES = ["running", "exited", "cancelled", "timeout", "interrupted", "unconfirmed"] as const;
const REASONS = ["untrusted", "other-owner", "unreachable", "history-unavailable"] as const;
const TERMINAL_CONTROL = /[\u0000-\u001F\u007F-\u009F]/;
const REQUEST_KEYS = ["version", "requestId"];
const CHANGED_KEYS = ["version", "generation"];
const RESET_KEYS = ["version", "generation"];
const RESET_OPTIONAL = ["ownerSessionId", "anchor"];
const REPLY_KEYS = ["version", "requestId", "ownerSessionId", "anchor", "generation", "availability"];
const REPLY_OPTIONAL = ["reason", "records", "historyIncomplete"];
const RECORD_KEYS = ["executionId", "label", "status", "exitCode", "startedAt", "terminalAt", "lastOutputAt"];

export type JobsClaim = "ready" | "other-owner" | "inactive";
export type JobsViewReason = (typeof REASONS)[number];
export interface JobsViewRequest { version: typeof JOBS_VIEW_VERSION; requestId: string; detailExecutionId?: string }
export interface JobsViewChanged { version: typeof JOBS_VIEW_VERSION; generation: string }
export interface JobsViewReset { version: typeof JOBS_VIEW_VERSION; generation: string; ownerSessionId?: string; anchor?: string | null }
export interface JobsViewRecord {
	executionId: string;
	label: string;
	/** Human-only bounded single-line command preview; not persisted in Async Bash events. */
	commandPreview?: string;
	/** Present only for the requested detail. Empty text is a known empty display tail. */
	output?: { text: string; truncated: boolean };
	status: (typeof STATUSES)[number];
	/** Running past its checkpoint until the model renews it. Absent means false. */
	overdue?: boolean;
	exitCode: number | null;
	startedAt: number;
	terminalAt: number | null;
	lastOutputAt: number | null;
}
export interface JobsViewReply {
	version: typeof JOBS_VIEW_VERSION;
	requestId: string;
	ownerSessionId: string;
	anchor: string | null;
	generation: string;
	availability: "ready" | "unavailable";
	reason?: JobsViewReason;
	/** Known rows remain useful when some in-scope history cannot be read. */
	historyIncomplete?: true;
	/** Live and retained background jobs for the current session and branch. */
	records?: JobsViewRecord[];
}
export interface JobsViewSource {
	list(scope: BashScope, detailExecutionId?: string): BashExecutionView[];
	subscribeDisplay(listener: () => void): () => void;
	/** Execution owners publish history; read-only sources may supply projections alone. */
	subscribeHistory?(listener: (view: BashExecutionView) => void): () => void;
}

interface RetainedJob { version: 1; sessionId: string; branchAnchor: string | null; record: JobsViewRecord }

function parseRetainedJob(value: unknown): RetainedJob | undefined {
	if (!isRecord(value) || !keysExact(value, ["version", "sessionId", "branchAnchor", "record"]) || value.version !== 1
		|| !boundedText(value.sessionId, 256) || (value.branchAnchor !== null && !boundedText(value.branchAnchor, 256))) return undefined;
	const record = parseRecord(value.record);
	if (!record || record.status === "unconfirmed") return undefined;
	return { version: 1, sessionId: value.sessionId, branchAnchor: value.branchAnchor, record };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
function keysExact(record: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean {
	const allowed = new Set([...required, ...optional]);
	return Object.keys(record).every((key) => allowed.has(key)) && required.every((key) => key in record);
}
function boundedText(value: unknown, max: number): value is string {
	return typeof value === "string" && value.length > 0 && value.length <= max && !TERMINAL_CONTROL.test(value);
}
function instant(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}
function exitCode(value: unknown): value is number | null {
	return value === null || (typeof value === "number" && Number.isSafeInteger(value));
}
function leafId(ctx: ExtensionContext): string | null {
	const leaf = ctx.sessionManager.getLeafId();
	return typeof leaf === "string" && leaf.length > 0 ? leaf : null;
}
function scopeOf(ctx: ExtensionContext): BashScope {
	return {
		sessionId: ctx.sessionManager.getSessionId(),
		branchAnchor: leafId(ctx),
		branchIds: ctx.sessionManager.getBranch().map((entry) => entry.id),
	};
}

export function parseJobsViewRequest(value: unknown): JobsViewRequest | undefined {
	if (!isRecord(value) || !keysExact(value, REQUEST_KEYS, ["detailExecutionId"])) return undefined;
	if (value.version !== JOBS_VIEW_VERSION || !boundedText(value.requestId, 128)) return undefined;
	if (value.detailExecutionId !== undefined && !boundedText(value.detailExecutionId, 64)) return undefined;
	return { version: JOBS_VIEW_VERSION, requestId: value.requestId, ...(value.detailExecutionId === undefined ? {} : { detailExecutionId: value.detailExecutionId }) };
}
export function parseJobsViewChanged(value: unknown): JobsViewChanged | undefined {
	if (!isRecord(value) || !keysExact(value, CHANGED_KEYS)) return undefined;
	if (value.version !== JOBS_VIEW_VERSION || !boundedText(value.generation, 32)) return undefined;
	return { version: JOBS_VIEW_VERSION, generation: value.generation };
}
export function parseJobsViewReset(value: unknown): JobsViewReset | undefined {
	if (!isRecord(value) || !keysExact(value, RESET_KEYS, RESET_OPTIONAL)) return undefined;
	if (value.version !== JOBS_VIEW_VERSION || !boundedText(value.generation, 32)) return undefined;
	if ("ownerSessionId" in value && !boundedText(value.ownerSessionId, 256)) return undefined;
	if ("anchor" in value && value.anchor !== null && !boundedText(value.anchor, 256)) return undefined;
	return {
		version: JOBS_VIEW_VERSION,
		generation: value.generation,
		...("ownerSessionId" in value ? { ownerSessionId: value.ownerSessionId as string } : {}),
		...("anchor" in value ? { anchor: value.anchor as string | null } : {}),
	};
}
function parseRecords(value: unknown): JobsViewRecord[] | undefined {
	// The owner controls retention; validate every row without imposing a UI execution quota.
	if (!Array.isArray(value)) return undefined;
	const records: JobsViewRecord[] = [];
	for (const item of value) {
		const parsed = parseRecord(item);
		if (!parsed) return undefined;
		records.push(parsed);
	}
	return records;
}
function parseRecord(value: unknown): JobsViewRecord | undefined {
	if (!isRecord(value) || !keysExact(value, RECORD_KEYS, ["commandPreview", "overdue", "output"])) return undefined;
	if (value.overdue !== undefined && (typeof value.overdue !== "boolean" || (value.overdue && value.status !== "running"))) return undefined;
	if (!boundedText(value.executionId, 64) || !boundedText(value.label, 32)) return undefined;
	if (value.commandPreview !== undefined && !boundedText(value.commandPreview, 512)) return undefined;
	const output = value.output;
	if (output !== undefined && (!isRecord(output) || !keysExact(output, ["text", "truncated"])
		|| typeof output.text !== "string" || output.text.length > OUTPUT_MAX_BYTES || /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(output.text)
		|| typeof output.truncated !== "boolean")) return undefined;
	if (typeof value.status !== "string" || !STATUSES.includes(value.status as JobsViewRecord["status"])) return undefined;
	if (!exitCode(value.exitCode) || !instant(value.startedAt)) return undefined;
	if (value.terminalAt !== null && !instant(value.terminalAt)) return undefined;
	if (value.lastOutputAt !== null && !instant(value.lastOutputAt)) return undefined;
	if ((value.status === "running" || value.status === "unconfirmed") && (value.exitCode !== null || value.terminalAt !== null)) return undefined;
	return {
		executionId: value.executionId,
		label: value.label,
		...(value.commandPreview === undefined ? {} : { commandPreview: value.commandPreview as string }),
		status: value.status as JobsViewRecord["status"],
		...(output === undefined ? {} : { output: { text: output.text as string, truncated: output.truncated as boolean } }),
		...(value.overdue === true ? { overdue: true } : {}),
		exitCode: value.exitCode,
		startedAt: value.startedAt,
		terminalAt: value.terminalAt as number | null,
		lastOutputAt: value.lastOutputAt as number | null,
	};
}
export function parseJobsViewReply(value: unknown): { ok: true; value: JobsViewReply } | { ok: false } {
	if (!isRecord(value) || !keysExact(value, REPLY_KEYS, REPLY_OPTIONAL)) return { ok: false };
	if (value.version !== JOBS_VIEW_VERSION || !boundedText(value.requestId, 128) || !boundedText(value.ownerSessionId, 256)) return { ok: false };
	if (value.anchor !== null && !boundedText(value.anchor, 256)) return { ok: false };
	if (!boundedText(value.generation, 32) || (value.availability !== "ready" && value.availability !== "unavailable")) return { ok: false };
	if (value.availability === "unavailable") {
		if (!("reason" in value) || typeof value.reason !== "string" || !REASONS.includes(value.reason as JobsViewReason) || "records" in value || "historyIncomplete" in value) return { ok: false };
		return { ok: true, value: { version: JOBS_VIEW_VERSION, requestId: value.requestId, ownerSessionId: value.ownerSessionId, anchor: value.anchor, generation: value.generation, availability: "unavailable", reason: value.reason as JobsViewReason } };
	}
	if ("reason" in value || ("historyIncomplete" in value && value.historyIncomplete !== true)) return { ok: false };
	const records = parseRecords(value.records);
	if (!records) return { ok: false };
	return { ok: true, value: { version: JOBS_VIEW_VERSION, requestId: value.requestId, ownerSessionId: value.ownerSessionId, anchor: value.anchor, generation: value.generation, availability: "ready", records, ...(value.historyIncomplete === true ? { historyIncomplete: true } : {}) } };
}

export const JOBS_MIN_VISIBLE_SUCCESS_MS = 0;

/** Foreground work stays out. A positive threshold can hide short successful background exits. */
export function isVisibleBackgroundJob(view: BashExecutionView, minSuccessMs = JOBS_MIN_VISIBLE_SUCCESS_MS): boolean {
	if (!view.background) return false;
	if (view.status === "running" || view.status !== "exited" || view.exitCode !== 0) return true;
	if (minSuccessMs <= 0) return true;
	return view.terminalAt !== null && view.terminalAt - view.startedAt >= minSuccessMs;
}

function statusRank(status: JobsViewRecord["status"]): number {
	return status === "running" ? 0 : 1;
}

export function compareJobsViewRecords(left: JobsViewRecord, right: JobsViewRecord): number {
	return statusRank(left.status) - statusRank(right.status) || left.startedAt - right.startedAt || left.executionId.localeCompare(right.executionId);
}

function project(view: BashExecutionView, detailExecutionId?: string): JobsViewRecord {
	const running = view.status === "running";
	return {
		executionId: view.executionId,
		label: view.label,
		commandPreview: view.commandPreview,
		...(view.executionId === detailExecutionId ? { output: { text: view.output, truncated: view.truncated } } : {}),
		status: view.status,
		...(running && view.overdue ? { overdue: true } : {}),
		exitCode: running ? null : view.exitCode,
		startedAt: view.startedAt,
		terminalAt: running ? null : view.terminalAt,
		lastOutputAt: view.lastOutputAt,
	};
}

export function registerJobsView(pi: ExtensionAPI, source: JobsViewSource, claim: () => JobsClaim) {
	let ctx: ExtensionContext | undefined;
	let generation = 0;
	let bound = false;
	let boundSession = "";
	let boundAnchor: string | null = null;
	const generationId = () => String(generation);
	const emit = (name: string, data: unknown) => { try { pi.events.emit(name, data); } catch { /* Observer delivery cannot change execution. */ } };
	const retained = new Map<string, RetainedJob>();
	let unreadableHistory: Array<{ branchAnchor: string | null } | undefined> = [];
	let writeWarning = false;
	const unsubscribe = source.subscribeDisplay(() => { if (bound) invalidate(); });
	const unsubscribeHistory = source.subscribeHistory?.(view => {
		// Native custom entries attach to the current leaf. An old branch's closure must not export its output on a sibling.
		if (!ctx || ctx.isProjectTrusted?.() !== true || !view.background || !inBashScope(view, scopeOf(ctx))) return;
		const saved = parseRetainedJob({ version: 1, sessionId: view.sessionId, branchAnchor: view.branchAnchor, record: project(view, view.executionId) });
		if (!saved) return;
		retained.set(view.executionId, saved);
		try { pi.appendEntry(JOBS_HISTORY_ENTRY, saved); }
		catch {
			if (!writeWarning) {
				writeWarning = true;
				try { ctx.ui.notify("Job history could not be saved; reload may lose job details.", "warning"); } catch { /* Execution still owns its result. */ }
			}
		}
	});
	const restore = (context: ExtensionContext): void => {
		retained.clear(); unreadableHistory = [];
		if (context.isProjectTrusted?.() !== true) return;
		try {
			for (const entry of context.sessionManager.getEntries?.() ?? []) {
				if (entry.type !== "custom" || entry.customType !== JOBS_HISTORY_ENTRY) continue;
				const data = entry.data;
				if (isRecord(data) && typeof data.sessionId === "string" && data.sessionId !== context.sessionManager.getSessionId()) continue;
				const saved = parseRetainedJob(data);
				if (!saved) {
					unreadableHistory.push(isRecord(data) && (data.branchAnchor === null || boundedText(data.branchAnchor, 256))
						? { branchAnchor: data.branchAnchor } : undefined);
					continue;
				}
				retained.set(saved.record.executionId, saved);
			}
		} catch { unreadableHistory.push(undefined); }
	};
	const invalidate = (): void => {
		if (!bound) return;
		emit(JOBS_VIEW_CHANGED_EVENT, { version: JOBS_VIEW_VERSION, generation: generationId() } satisfies JobsViewChanged);
	};
	const answer = (data: unknown): void => {
		const request = parseJobsViewRequest(data);
		if (!request || !ctx || !bound) return;
		const ownerSessionId = ctx.sessionManager.getSessionId();
		if (!ownerSessionId) return;
		const anchor = leafId(ctx);
		const trusted = ctx.isProjectTrusted();
		const mode = claim();
		let reason: JobsViewReason | undefined = !trusted ? "untrusted" : mode === "other-owner" ? "other-owner" : mode === "inactive" ? "unreachable" : undefined;
		const records = new Map<string, JobsViewRecord>();
		let historyIncomplete = false;
		if (!reason) {
			const scope = scopeOf(ctx);
			historyIncomplete = unreadableHistory.some(entry => !entry || inBashScope({ sessionId: scope.sessionId, ...entry }, scope));
			for (const saved of retained.values()) {
				if (!inBashScope(saved, scope)) continue;
				const { output, overdue: _overdue, ...record } = saved.record;
				records.set(record.executionId, { ...record, status: record.status === "running" ? "unconfirmed" : record.status,
					...(record.executionId === request.detailExecutionId && output ? { output } : {}) });
			}
			for (const view of source.list(scope, request.detailExecutionId)) {
				if (isVisibleBackgroundJob(view)) records.set(view.executionId, project(view, request.detailExecutionId));
			}
		}
		if (!reason && historyIncomplete && records.size === 0) reason = "history-unavailable";
		const reply: JobsViewReply = reason
			? { version: JOBS_VIEW_VERSION, requestId: request.requestId, ownerSessionId, anchor, generation: generationId(), availability: "unavailable", reason }
			: { version: JOBS_VIEW_VERSION, requestId: request.requestId, ownerSessionId, anchor, generation: generationId(), availability: "ready", records: [...records.values()].sort(compareJobsViewRecords), ...(historyIncomplete ? { historyIncomplete: true } : {}) };
		const parsed = parseJobsViewReply(reply);
		if (parsed.ok) emit(JOBS_VIEW_EVENT, parsed.value);
	};
	pi.events.on(JOBS_VIEW_REQUEST_EVENT, answer);
	const bind = (next: ExtensionContext): void => {
		ctx = next;
		restore(next);
		generation += 1;
		bound = true;
		boundSession = next.sessionManager.getSessionId() ?? "";
		boundAnchor = leafId(next);
		const ownerSessionId = next.sessionManager.getSessionId();
		emit(JOBS_VIEW_RESET_EVENT, { version: JOBS_VIEW_VERSION, generation: generationId(), ...(ownerSessionId ? { ownerSessionId } : {}), anchor: boundAnchor } satisfies JobsViewReset);
		emit(JOBS_VIEW_CHANGED_EVENT, { version: JOBS_VIEW_VERSION, generation: generationId() } satisfies JobsViewChanged);
	};
	return {
		bind,
		ensure(next: ExtensionContext) {
			const sessionId = next.sessionManager.getSessionId() ?? "";
			const anchor = leafId(next);
			if (bound && boundSession === sessionId && boundAnchor === anchor) { ctx = next; return; }
			bind(next);
		},
		unbind() {
			bound = false;
			generation += 1;
			ctx = undefined;
			boundSession = "";
			boundAnchor = null;
			emit(JOBS_VIEW_RESET_EVENT, { version: JOBS_VIEW_VERSION, generation: generationId() } satisfies JobsViewReset);
		},
		dispose() { unsubscribe(); unsubscribeHistory?.(); },
	};
}
