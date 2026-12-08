import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

interface PackageManifest {
	name?: string;
	private?: boolean;
	type?: string;
	files?: string[];
	dependencies?: Record<string, string>;
	peerDependencies?: Record<string, string>;
	devDependencies?: Record<string, string>;
	scripts?: Record<string, string>;
	pi?: { extensions?: string[] };
}

const ROOT = new URL("../", import.meta.url);

test("package exposes the maintained extensions and their Pi peers", async () => {
	const manifest = JSON.parse(
		await readFile(new URL("package.json", ROOT), "utf8"),
	) as PackageManifest;

	assert.equal(manifest.name, "@csheng/pi-extensions");
	assert.equal(manifest.private, true);
	assert.equal(manifest.type, "module");
	assert.deepEqual(manifest.files, ["config/", "extensions/"]);
	const extensions = manifest.pi?.extensions;
	assert.ok(extensions);
	const maintained = [
		"multi-skill-mentions", "fast-gpt", "agents", "status-footer", "work-timing", "agents-ui",
		"tasklist", "notices", "tasks-ui", "jobs-ui", "agent-bark", "async-bash", "cache-keepalive",
	].map(name => name === "agent-bark" ? `./extensions/${name}.ts` : `./extensions/${name}/index.ts`);
	assert.deepEqual([...extensions].sort(), maintained.sort(), "all promised extensions remain exported, once each");
	for (const path of extensions) {
		const entry = await import(new URL(path, ROOT).href);
		assert.equal(typeof entry.default, "function", `${path} exposes a Pi extension factory`);
	}
	assert.deepEqual(manifest.peerDependencies, {
		"@earendil-works/pi-ai": "*",
		"@earendil-works/pi-coding-agent": "*",
		"@earendil-works/pi-tui": "*",
		typebox: "*",
	});
	assert.ok(manifest.devDependencies?.["@earendil-works/pi-ai"]);
	assert.ok(manifest.devDependencies?.["@earendil-works/pi-coding-agent"]);
	assert.ok(manifest.devDependencies?.["@earendil-works/pi-tui"]);
	assert.ok(manifest.devDependencies?.typebox);
	assert.equal(manifest.dependencies, undefined);
	assert.match(manifest.scripts?.["e2e:agents"] ?? "", /(?:^|\s)(?:\.\/)?scripts\/run-live-agents-e2e\.ts(?:\s|$)/,
		"the documented command dispatches to the live E2E runner");
});
