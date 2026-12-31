import {applyPatches, enablePatches, produceWithPatches} from "../src/immer"

enablePatches()

test("own constructor key patches replay", () => {
	const base = JSON.parse('{"constructor":{"x":1}}')
	const [next, patches] = produceWithPatches(base, (draft: any) => {
		draft.constructor.x = 2
	})
	expect(patches).toEqual([
		{op: "replace", path: ["constructor", "x"], value: 2}
	])
	const replayed = applyPatches(base, patches as any)
	expect(replayed).toEqual(next)
})

test("own __proto__ key patches replay", () => {
	const base = JSON.parse('{"__proto__":{"x":1}}')
	const [next, patches] = produceWithPatches(base, (draft: any) => {
		draft.__proto__.x = 2
	})
	const replayed = applyPatches(base, patches as any)
	expect(replayed).toEqual(next)
})
