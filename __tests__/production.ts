import {afterEach, expect, test, vi} from "vitest"

const nodeProcess = (globalThis as any).process
const originalNodeEnv = nodeProcess.env.NODE_ENV

afterEach(() => {
	if (originalNodeEnv === undefined) {
		delete nodeProcess.env.NODE_ENV
	} else {
		nodeProcess.env.NODE_ENV = originalNodeEnv
	}
	;(globalThis as any).process = nodeProcess
	vi.resetModules()
})

async function importIsProduction() {
	vi.resetModules()
	return (await import("../src/utils/production")).IS_PRODUCTION
}

test("IS_PRODUCTION reads NODE_ENV", async () => {
	nodeProcess.env.NODE_ENV = "production"
	expect(await importIsProduction()).toBe(true)
	nodeProcess.env.NODE_ENV = "development"
	expect(await importIsProduction()).toBe(false)
})

test("IS_PRODUCTION is false when there is no process global", async () => {
	delete (globalThis as any).process
	expect(await importIsProduction()).toBe(false)
})
