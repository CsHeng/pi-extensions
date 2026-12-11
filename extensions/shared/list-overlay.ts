import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { Key, matchesKey, SelectList, truncateToWidth, visibleWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";
import { INSPECTION_OVERLAY_OPTIONS, inspectionOverlayHeight } from "./inspection-layout.ts";

export interface ListOverlayOptions { pageSize?: number }

function isPageKey(data: string, name: "pageUp" | "pageDown"): boolean {
	return data === name || matchesKey(data, Key[name]);
}

export async function openListOverlay(
	ctx: ExtensionContext,
	title: string,
	rows: (width: number, theme: Theme) => string[],
	options?: ListOverlayOptions,
): Promise<void> {
	const pageSize = options?.pageSize && options.pageSize > 0 ? Math.floor(options.pageSize) : 0;
	await ctx.ui.custom<void>((tui, theme, _keys, done) => {
		let width = -1;
		let height = -1;
		let page = 0;
		let list: SelectList;
		let bodyHeight = 0;
		let listWidth = 0;
		let previousRows = "";
		const rebuild = (nextWidth: number, content: string[]) => {
			const selected = list?.getSelectedItem()?.value;
			width = nextWidth;
			height = tui.terminal.rows;
			const outerHeight = inspectionOverlayHeight(height);
			bodyHeight = Math.max(0, outerHeight - 4);
			listWidth = Math.max(0, width - (width >= 4 ? 4 : 2));
			const items = content.map((label, index) => ({ value: String(index), label }));
			const visibleItems = Math.max(1, bodyHeight - (items.length > bodyHeight ? 1 : 0));
			list = new SelectList(items, visibleItems, {
				selectedPrefix: text => theme.fg("accent", text),
				selectedText: text => text, // Keep done-title strike/dim and state colors.
				description: text => theme.fg("muted", text),
				scrollInfo: text => theme.fg("dim", text),
				noMatch: text => theme.fg("dim", text),
			}, { maxPrimaryColumnWidth: Math.max(1, listWidth - 2) });
			if (selected !== undefined) list.setSelectedIndex(Number(selected));
			list.onCancel = () => done();
			list.onSelect = () => done();
		};
		const pageOf = (content: string[]) => {
			if (pageSize <= 0) return { visible: content, footer: "↑↓ navigate · Enter/Esc close", pages: 1 };
			const pinned = content.length > 0 ? content[0] : undefined;
			const body = pinned !== undefined ? content.slice(1) : content;
			const pages = Math.max(1, Math.ceil(body.length / pageSize));
			page = Math.min(page, pages - 1);
			const start = page * pageSize;
			const slice = body.slice(start, start + pageSize);
			const from = body.length === 0 ? 0 : start + 1;
			const to = Math.min(body.length, start + slice.length);
			const footer = pages > 1
				? `↑↓ navigate · pgup/pgdn · ${from}–${to} of ${body.length} · Enter/Esc close`
				: "↑↓ navigate · Enter/Esc close";
			return { visible: pinned !== undefined ? [pinned, ...slice] : slice, footer, pages };
		};
		return {
			render(nextWidth: number) {
				const interiorWidth = Math.max(0, nextWidth - (nextWidth >= 4 ? 4 : 2));
				const content = rows(Math.max(0, interiorWidth - 2), theme);
				const paged = pageOf(content);
				const serialized = `${page}\n${paged.visible.join("\n")}`;
				if (width !== nextWidth || height !== tui.terminal.rows || previousRows !== serialized) {
					rebuild(nextWidth, paged.visible); previousRows = serialized;
				}
				const outerHeight = inspectionOverlayHeight(height);
				const footer = theme.fg("dim", paged.footer);
				if (outerHeight === 1) return [truncateToWidth(footer, Math.max(0, width), "…")];
				const frame = (line: string) => {
					const clipped = truncateToWidth(line, listWidth, "…");
					const padding = width >= 4 ? " " : "";
					return truncateToWidth(theme.fg("border", `│${padding}`) + clipped + " ".repeat(Math.max(0, listWidth - visibleWidth(clipped))) + theme.fg("border", `${padding}│`), Math.max(0, width), "");
				};
				const border = (left: string, right: string) => theme.fg("border", truncateToWidth(left + "─".repeat(Math.max(0, width - 2)) + right, Math.max(0, width), ""));
				const lines = [border("╭", "╮")];
				if (outerHeight >= 4) {
					const titleText = truncateToWidth(title, Math.max(0, listWidth - 2), "…");
					lines.push(frame(theme.fg("accent", titleText + " ".repeat(Math.max(0, listWidth - visibleWidth(titleText) - 1)) + "×")));
					// SelectList reserves two safety cells; the enclosing frame owns those cells.
					const body = content.length ? list.render(listWidth + 2).slice(0, bodyHeight) : [];
					while (body.length < bodyHeight) body.push("");
					lines.push(...body.map(frame));
				}
				if (outerHeight >= 3) lines.push(frame(footer));
				lines.push(border("╰", "╯"));
				return lines;
			},
			invalidate() { width = -1; },
			handleMouse(event: TuiMouseEvent) {
				if (tui.mode !== "fullscreen") return undefined;
				if (inspectionOverlayHeight(height) >= 4 && event.button === "left" && event.y === 1 && event.x >= width - 4) {
					if (event.type === "click") done();
					return { handled: true };
				}
				if (event.y < 2 || event.y >= 2 + bodyHeight) return undefined;
				return list?.handleMouse({ ...event, x: event.x - (width >= 4 ? 2 : 1), y: event.y - 2, width: listWidth });
			},
			handleInput(data: string) {
				if (matchesKey(data, Key.escape)) { done(); return; }
				if (pageSize > 0 && (isPageKey(data, "pageDown") || isPageKey(data, "pageUp"))) {
					page = Math.max(0, page + (isPageKey(data, "pageDown") ? 1 : -1));
					tui.requestRender();
					return;
				}
				list?.handleInput(data); tui.requestRender();
			},
		};
	}, { overlay: true, overlayOptions: INSPECTION_OVERLAY_OPTIONS });
}
