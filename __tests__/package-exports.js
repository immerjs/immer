"use strict"
import fs from "fs"
import path from "path"
import pkg from "../package.json"

// Needs `dist`, so it only runs against the build
describe.runIf(global.USES_BUILD)("package exports", () => {
	it.each(["development", "production"])(
		"the %s ES module works without a `process` global",
		condition => {
			const file = pkg.exports["."].import[condition]
			const code = fs.readFileSync(path.resolve(__dirname, "..", file), "utf8")
			expect(code).toContain("produce")
			expect(code).not.toMatch(/\bprocess\s*\./)
		}
	)
})
