export type QuotaProvider = "openai-codex" | "anthropic";

interface QuotaWindow {
	minutes: number;
	usedPercent: number;
	resetAt: number;
}

function decimal(value: string | undefined): number {
	return value && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
}

function readQuota(provider: QuotaProvider, headers: Record<string, string>, now: number): QuotaWindow[] {
	const windows: QuotaWindow[] = [];
	function addWindow(minutes: number, usedPercent: number, resetSeconds: number): void {
		const resetAt = resetSeconds * 1000;
		if (!(usedPercent >= 0 && usedPercent <= 100)) return;
		if (!Number.isSafeInteger(minutes) || minutes <= 0) return;
		if (!Number.isInteger(resetSeconds) || !Number.isSafeInteger(resetAt) || resetAt <= now) return;
		windows.push({ minutes, usedPercent, resetAt });
	}

	if (provider === "openai-codex") {
		for (const window of ["primary", "secondary"]) {
			const prefix = `x-codex-${window}-`;
			addWindow(
				decimal(headers[`${prefix}window-minutes`]),
				decimal(headers[`${prefix}used-percent`]),
				decimal(headers[`${prefix}reset-at`]),
			);
		}
	} else {
		for (const [window, minutes] of [["5h", 300], ["7d", 10_080]] as const) {
			const prefix = `anthropic-ratelimit-unified-${window}-`;
			addWindow(minutes, decimal(headers[`${prefix}utilization`]) * 100, decimal(headers[`${prefix}reset`]));
		}
	}
	return windows;
}

function windowLabel(minutes: number): string {
	if (minutes === 10_080) return "weekly";
	if (minutes % 1440 === 0) return `${minutes / 1440}d`;
	if (minutes % 60 === 0) return `${minutes / 60}h`;
	return `${minutes}m`;
}

function formatQuota(windows: readonly QuotaWindow[], now: number): string {
	const fields = windows
		.filter((window) => window.resetAt > now)
		.map(({ minutes, usedPercent }) => `${windowLabel(minutes)} ${Number((100 - usedPercent).toFixed(1))}%`);
	return fields.length ? `Q:${fields.join(" / ")} left (last)` : "";
}

const MAX_TIMER_DELAY = 2_147_483_647;

export class FooterQuota {
	private pending: { provider: QuotaProvider; windows: QuotaWindow[]; rateLimited: boolean } | undefined;
	private observed: QuotaWindow[] = [];
	private timer: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly redraw: () => void) {}

	begin(provider: QuotaProvider | undefined): void {
		this.clear();
		if (provider) this.pending = { provider, windows: [], rateLimited: false };
	}

	response(status: number, headers: Record<string, string>): void {
		if (!this.pending) return;
		this.pending.rateLimited = status === 429;
		this.pending.windows = this.pending.rateLimited || (status >= 200 && status < 300)
			? readQuota(this.pending.provider, headers, Date.now()) : [];
	}

	settle(provider: QuotaProvider, streamFailed: boolean): void {
		const pending = this.pending;
		this.pending = undefined;
		if (!pending || pending.provider !== provider || (streamFailed && !pending.rateLimited)) return;
		this.observed = pending.windows;
		if (this.observed.length > 0) this.expire();
	}

	format(): string {
		return formatQuota(this.observed, Date.now());
	}

	clear(redraw = true): void {
		const hadObservation = this.observed.length > 0;
		this.pending = undefined;
		this.observed = [];
		clearTimeout(this.timer);
		this.timer = undefined;
		if (redraw && hadObservation) this.redraw();
	}

	private expire(): void {
		const now = Date.now();
		this.observed = this.observed.filter((window) => window.resetAt > now);
		const nextReset = Math.min(...this.observed.map((window) => window.resetAt));
		this.timer = Number.isFinite(nextReset)
			? setTimeout(() => this.expire(), Math.min(nextReset - now, MAX_TIMER_DELAY)).unref()
			: undefined;
		this.redraw();
	}
}
