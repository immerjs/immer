import {spawnSync} from "node:child_process"
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from "node:fs"
import {join} from "node:path"

test.runIf(global.USES_BUILD).each([
	["obsolete snapshot only", "", 0],
	["collection failure", 'throw new Error("collection failure")', 1],
	["failed test", 'test("failed test", () => expect(1).toBe(2))', 1],
	[
		"unhandled error",
		'test("reject", () => { Promise.reject(new Error("unhandled error")) })',
		1
	]
])(
	"build suite exit code: %s",
	(name, code, expected) => {
		const result = runBuildSuite(code)
		if (result.error) throw result.error
		const output = result.stdout + result.stderr
		expect(output).toContain("1 obsolete")
		if (code) expect(output).toContain(name)
		expect(result.status, output).toBe(expected)
	},
	30000
)

function runBuildSuite(code) {
	const dir = mkdtempSync("vitest-build-")
	try {
		const tests = join(dir, "__tests__")
		const snapshots = join(tests, "__prod_snapshots__")
		mkdirSync(snapshots, {recursive: true})
		writeFileSync(join(tests, "pass.js"), 'test("pass", () => {})')
		writeFileSync(join(snapshots, "pass.js.snap"), "exports[`old 1`] = `1`;")
		if (code) writeFileSync(join(tests, "failure.js"), code)

		return spawnSync(
			process.execPath,
			[
				require.resolve("vitest/vitest.mjs"),
				"run",
				"--config",
				"vitest.config.build.ts",
				"--dir",
				dir,
				"--no-cache",
				"--no-color"
			],
			{encoding: "utf8", env: {...process.env, CI: "true"}, timeout: 25000}
		)
	} finally {
		rmSync(dir, {recursive: true, force: true})
	}
}
