import assert from "node:assert/strict";
import test from "node:test";
import { inventoryProblems } from "../scripts/test-lane-inventory.ts";

test("the full test glob and the lane manifest cover the same checkout entries", () => {
	assert.deepEqual(inventoryProblems(), []);
});

test("inventory reports duplicate, stale and unassigned entries", () => {
	const groups = { fast: ["both.test.ts"], isolated: ["both.test.ts", "gone.test.ts"] };
	assert.deepEqual(inventoryProblems(["both.test.ts", "new.test.ts"], groups).sort(), [
		"duplicate assignment: both.test.ts (fast, isolated)",
		"missing file: gone.test.ts",
		"unassigned: new.test.ts",
	]);
});
