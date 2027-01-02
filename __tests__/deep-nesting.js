"use strict"
import {
	produce,
	produceWithPatches,
	applyPatches,
	enablePatches,
	enableMapSet,
	freeze
} from "../src/immer"

enablePatches()
enableMapSet()

// Deeper than the default call stack allows for any recursive walk
const DEPTH = 50000

function deepObject(depth) {
	let node = {value: 0}
	for (let i = 0; i < depth; i++) node = {child: node}
	return node
}

function deepArray(depth) {
	let node = [0]
	for (let i = 0; i < depth; i++) node = [node]
	return node
}

function deepMap(depth) {
	let node = new Map([["value", 0]])
	for (let i = 0; i < depth; i++) node = new Map([["child", node]])
	return node
}

function leaf(node) {
	while (node.child) node = node.child
	return node
}

describe("deeply nested values", () => {
	it("deep-freezes a deep base on a no-op produce", () => {
		const base = deepObject(DEPTH)
		const result = produce(base, () => {})
		expect(result).toBe(base)
		expect(Object.isFrozen(leaf(result))).toBe(true)
	})

	it("deep-freezes deep arrays and Maps", () => {
		const arr = produce(deepArray(DEPTH), () => {})
		let node = arr
		while (Array.isArray(node[0])) node = node[0]
		expect(Object.isFrozen(node)).toBe(true)

		const map = produce(deepMap(DEPTH), () => {})
		let mapNode = map
		while (mapNode.has("child")) mapNode = mapNode.get("child")
		expect(() => mapNode.set("value", 1)).toThrow()
	})

	it("deep-freezes a deep value inserted into a draft", () => {
		const result = produce({}, draft => {
			draft.payload = deepObject(DEPTH)
		})
		expect(Object.isFrozen(leaf(result.payload))).toBe(true)
	})

	it("finalizes a deep value returned from the recipe", () => {
		const result = produce({}, () => deepObject(DEPTH))
		expect(Object.isFrozen(leaf(result))).toBe(true)
	})

	it("updates a leaf at the bottom of a deep tree", () => {
		const base = deepObject(DEPTH)
		const result = produce(base, draft => {
			leaf(draft).value = 1
		})
		expect(leaf(result).value).toBe(1)
		expect(leaf(base).value).toBe(0)
	})

	it("generates and applies patches for a deep leaf update", () => {
		const base = deepObject(DEPTH)
		const [result, patches] = produceWithPatches(base, draft => {
			leaf(draft).value = 1
		})
		expect(patches).toHaveLength(1)
		expect(patches[0].path).toHaveLength(DEPTH + 1)
		expect(leaf(applyPatches(base, patches)).value).toBe(1)
		expect(leaf(result).value).toBe(1)
	})

	it("replays a patch that inserts a deeply nested value", () => {
		const [result, patches, inverse] = produceWithPatches({}, draft => {
			draft.payload = new Map([["items", new Set([deepObject(DEPTH), 1])]])
		})
		const replayed = applyPatches({}, patches)
		const [tree, last] = replayed.payload.get("items")
		expect(last).toBe(1)
		expect(leaf(tree).value).toBe(0)
		const [original] = result.payload.get("items")
		expect(leaf(tree)).not.toBe(leaf(original))
		expect(applyPatches(replayed, inverse)).toEqual({})
	})

	it("handles a freeze call made from a getter during a deep freeze", () => {
		const inner = deepObject(100)
		const obj = {
			get nested() {
				freeze(inner, true)
				return inner
			},
			sibling: deepObject(100)
		}
		freeze(obj, true)
		expect(Object.isFrozen(leaf(inner))).toBe(true)
		expect(Object.isFrozen(leaf(obj.sibling))).toBe(true)
	})

	it("still stops at cycles in a deep freeze", () => {
		const a = {name: "a"}
		const b = {a}
		a.b = b
		const result = produce({}, draft => {
			draft.a = a
		})
		expect(Object.isFrozen(result.a.b)).toBe(true)
	})
})
