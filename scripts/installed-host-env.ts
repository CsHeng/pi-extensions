import { spawnSync } from "node:child_process";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function utilLinuxScriptAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
	const result = spawnSync("script", ["--version"], { env, encoding: "utf8", timeout: 5000, maxBuffer: 4096 });
	return result.status === 0 && (result.stdout ?? "").includes("util-linux");
}

export function installedHostEnvironment(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
	const localBins = new Set<string>();
	for (let dir = resolve(fileURLToPath(new URL("../", import.meta.url))); ; dir = dirname(dir)) {
		localBins.add(join(dir, "node_modules", ".bin"));
		if (dirname(dir) === dir) break;
	}
	return { ...source, PATH: (source.PATH ?? "").split(delimiter).filter(path => !localBins.has(resolve(path))).join(delimiter) };
}
