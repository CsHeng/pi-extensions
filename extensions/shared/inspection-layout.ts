import type { OverlayOptions } from "@earendil-works/pi-tui";

/** Inspection geometry follows the terminal, independent of the current record or list size. */
export const INSPECTION_OVERLAY_OPTIONS = {
	anchor: "center", width: "90%", maxHeight: "85%", margin: 1,
} satisfies OverlayOptions;

/** Match Pi's percentage height and one-row margins so the host never clips the bottom border. */
export function inspectionOverlayHeight(terminalRows: number): number {
	return Math.max(1, Math.min(Math.floor(terminalRows * 0.85), terminalRows - 2));
}
