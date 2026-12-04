import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const REPO_ROOT = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const PASS = {
	result: "pass",
	managed_tool: 1,
	command: 1,
	ui: 1,
	source_identity: 1,
	extension_off_managed_tool: 0,
	extension_off_ui: 0,
} as const;

async function setupProbe(t: test.TestContext, source: "installed" | "temporary") {
	const shimRoot = await mkdtemp(join(tmpdir(), "agent-pi-shim-"));
	t.after(async () => rm(shimRoot, { recursive: true, force: true }));
	const shim = join(shimRoot, "pi");
	await writeFile(shim, `#!/usr/bin/env bash
set -euo pipefail
agent_dir="\${PI_CODING_AGENT_DIR:?}"
[[ \${PI_OFFLINE:-} == 1 ]]
[[ \${PI_EXTENSIONS_PROBE_PACKAGE_ROOT} == "$EXPECTED_ROOT" ]]
no_extensions=0
extensions=()
prev=""
for argument in "$@"; do
	if [[ $argument == --no-extensions ]]; then no_extensions=1; fi
	if [[ $prev == --extension ]]; then extensions+=("$argument"); fi
	prev=$argument
done
if [[ $EXPECTED_SOURCE == installed ]]; then
	jq -e --arg root "$EXPECTED_ROOT" '.packages == [$root]' "\${agent_dir}/settings.json" >/dev/null
	[[ \${#extensions[@]} -eq 1 ]]
else
	[[ ! -e "\${agent_dir}/settings.json" && $no_extensions == 1 ]]
	if [[ \${#extensions[@]} != 1 ]]; then
		[[ \${#extensions[@]} -eq 3 ]]
		[[ \${extensions[0]} == "$EXPECTED_ROOT/extensions/agents/index.ts" ]]
		[[ \${extensions[1]} == "$EXPECTED_ROOT/extensions/agents-ui/index.ts" ]]
	fi
fi
if [[ $no_extensions == 0 || \${#extensions[@]} -gt 1 ]]; then
	printf '%s\\n' \\
		'{"type":"response","command":"get_commands","success":true,"data":{"commands":[{"name":"agents"},{"name":"agents-ui"}]}}' \\
		'{"type":"response","command":"get_entries","success":true,"data":{"entries":[{"type":"custom","customType":"agents-probe","data":{"managed":true,"managedSource":true,"ui":true}}]}}'
else
	printf '%s\\n' \\
		'{"type":"response","command":"get_commands","success":true,"data":{"commands":[]}}' \\
		'{"type":"response","command":"get_entries","success":true,"data":{"entries":[{"type":"custom","customType":"agents-probe","data":{"managed":false,"managedSource":false,"ui":false}}]}}'
fi
# Real Pi reads stdin to EOF; a shim that exits first sends SIGPIPE to the probe's pipefail writer.
cat >/dev/null || true
`);
	await chmod(shim, 0o700);
	const script = join(REPO_ROOT, "scripts", `run-${source}-agents-probe.sh`);
	return {
		shim,
		run: () => spawnSync("bash", [script], {
			encoding: "utf8",
			env: { PATH: `${shimRoot}:${process.env.PATH ?? ""}`, TMPDIR: shimRoot, EXPECTED_ROOT: REPO_ROOT, EXPECTED_SOURCE: source },
		}),
	};
}

for (const source of ["installed", "temporary"] as const) {
	test(`${source} Agents probe distinguishes registration from extension-off`, async (t) => {
		const { shim, run } = await setupProbe(t, source);
		const result = run();
		assert.equal(result.status, 0, result.stderr);
		assert.deepEqual(JSON.parse(result.stdout), { ...PASS, source });
		await writeFile(shim, (await readFile(shim, "utf8")).replace('"managed":true', '"managed":false'));
		assert.notEqual(run().status, 0, "missing peer tools must not claim managed support");
	});
}
