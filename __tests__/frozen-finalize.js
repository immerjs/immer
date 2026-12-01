"use strict"
import {
	produce,
	produceWithPatches,
	createDraft,
	finishDraft,
	setAutoFreeze,
	freeze,
	enableMapSet,
	enablePatches,
	enableArrayMethods
} from "../src/immer"

enableMapSet()
enablePatches()

const {isFrozen} = Object

function findUnfrozen(value, path = [], seen = new Set()) {
	if (value === null || typeof value !== "object") return null
	if (seen.has(value)) return null
	seen.add(value)
	if (!isFrozen(value)) return path
	let entries
	if (value instanceof Map) entries = Array.from(value.entries())
	else if (value instanceof Set)
		entries = Array.from(value.values()).map((v, i) => [i, v])
	else entries = Object.keys(value).map(k => [k, value[k]])
	for (const [key, child] of entries) {
		const found = findUnfrozen(child, path.concat(key), seen)
		if (found) return found
	}
	return null
}

function expectDeepFrozen(value) {
	expect(findUnfrozen(value)).toBe(null)
}

function createFrozenBase() {
	return freeze(
		{
			items: Array.from({length: 5}, (_, i) => ({
				id: i,
				done: false,
				tags: [i]
			})),
			byId: {a: {nested: {value: 1}}, b: {nested: {value: 2}}},
			map: new Map([
				["x", {value: {deep: 1}}],
				["y", {value: {deep: 2}}]
			]),
			set: new Set([
				{id: 1, inner: {v: 1}},
				{id: 2, inner: {v: 2}}
			])
		},
		true
	)
}

runTests("without array methods")
describe("with array methods", () => {
	beforeAll(() => {
		enableArrayMethods()
	})
	runTests("with array methods")
})

function runTests(name) {
	describe("auto freeze of frozen state - " + name, () => {
		beforeAll(() => {
			setAutoFreeze(true)
		})

		it("deep freezes new objects pushed into a frozen array", () => {
			const base = createFrozenBase()
			const next = produce(base, draft => {
				draft.items.push({id: 99, done: false, tags: [{deep: {x: 1}}]})
			})
			expectDeepFrozen(next)
			expect(next.items[0]).toBe(base.items[0])
			expect(next.byId).toBe(base.byId)
		})

		it("deep freezes new objects assigned into nested drafts", () => {
			const base = createFrozenBase()
			const next = produce(base, draft => {
				draft.byId.a.nested.extra = {more: {deeper: [{x: 1}]}}
				draft.byId.c = {nested: {value: 3}}
			})
			expectDeepFrozen(next)
			expect(next.byId.b).toBe(base.byId.b)
		})

		it("deep freezes new objects added with splice and unshift", () => {
			const base = createFrozenBase()
			const next = produce(base, draft => {
				draft.items.splice(1, 1, {id: 100, tags: [{a: {}}]})
				draft.items.unshift({id: 101, tags: [{b: {}}]})
			})
			expectDeepFrozen(next)
			expect(next.items[0].id).toBe(101)
			expect(next.items[2].id).toBe(100)
		})

		it("deep freezes values written before a reordering method", () => {
			const base = createFrozenBase()
			const next = produce(base, draft => {
				draft.items[2] = {id: 50, tags: [{c: {}}]}
				draft.items[3].done = true
				draft.items.reverse()
				draft.items.sort((a, b) => a.id - b.id)
			})
			expectDeepFrozen(next)
			expect(next.items.map(item => item.id)).toEqual([0, 1, 3, 4, 50])
		})

		it("freezes arrays after removals and reorders", () => {
			const base = createFrozenBase()
			const next = produce(base, draft => {
				draft.items.splice(1, 2)
				draft.items.shift()
				draft.items.reverse()
			})
			expectDeepFrozen(next)
			expect(next.items[0]).toBe(base.items[4])
		})

		it("deep freezes a filtered array assigned back", () => {
			const base = createFrozenBase()
			const next = produce(base, draft => {
				draft.items[0].done = true
				draft.items = draft.items.filter(item => item.id !== 1)
				draft.items.push({id: 7, tags: [{d: {}}]})
			})
			expectDeepFrozen(next)
			expect(next.items[0].done).toBe(true)
			expect(next.items[1]).toBe(base.items[2])
		})

		it("deep freezes length changes followed by new entries", () => {
			const base = createFrozenBase()
			const next = produce(base, draft => {
				draft.items.length = 2
				draft.items.push({id: 8, tags: [{e: {}}]})
			})
			expectDeepFrozen(next)
			expect(next.items.length).toBe(3)
		})

		it("deep freezes new objects that wrap modified drafts", () => {
			const base = createFrozenBase()
			const next = produce(base, draft => {
				draft.items[1].done = true
				draft.wrapper = {item: draft.items[1], extra: {x: {}}}
			})
			expectDeepFrozen(next)
			expect(next.wrapper.item).toBe(next.items[1])
		})

		it("deep freezes drafts moved to another location", () => {
			const base = createFrozenBase()
			const next = produce(base, draft => {
				draft.byId.moved = draft.items[0]
				draft.items[0].done = true
				draft.items[0].tags.push({f: {}})
			})
			expectDeepFrozen(next)
			expect(next.byId.moved).toBe(next.items[0])
		})

		it("leaves an external value mutable after deleting its draft", () => {
			const payload = {count: 0}
			const next = produce({child: {}}, draft => {
				draft.child.payload = payload
				delete draft.child
			})
			expect(next).toEqual({})
			payload.count++
			expect(payload.count).toBe(1)
		})

		it("only freezes values in drafts that remain in the result", () => {
			const symbol = Symbol("kept")
			const base = freeze({group: {first: {}, second: {}}, [symbol]: {}}, true)
			const discarded = {inner: {}}
			const moved = {inner: {}}
			const kept = {inner: {}}
			const next = produce(base, draft => {
				draft.group.first.value = discarded
				draft.group.second.value = moved
				draft.wrapper = {child: draft.group.second}
				draft[symbol].value = kept
				delete draft.group
			})
			expect(isFrozen(discarded)).toBe(false)
			expect(isFrozen(discarded.inner)).toBe(false)
			expect(next.wrapper.child.value).toBe(moved)
			expectDeepFrozen(next)
			expectDeepFrozen(next[symbol])
		})

		it("leaves values mutable when their map and set entries are removed", () => {
			const base = {map: new Map([[undefined, {}]]), set: new Set([{}])}
			const fromMap = {}
			const fromSet = {}
			const next = produce(base, draft => {
				draft.map.get(undefined).value = fromMap
				for (const entry of draft.set) entry.value = fromSet
				draft.map.clear()
				draft.set.clear()
			})
			expect(next.map.size).toBe(0)
			expect(next.set.size).toBe(0)
			expectDeepFrozen(next)
			expect(isFrozen(fromMap)).toBe(false)
			expect(isFrozen(fromSet)).toBe(false)
		})

		it("deep freezes values returned from the recipe", () => {
			const base = createFrozenBase()
			const next = produce(base, draft => ({
				first: draft.items[0],
				fresh: {nested: {list: [{x: 1}]}}
			}))
			expectDeepFrozen(next)
			expect(next.first).toBe(base.items[0])
		})

		it("deep freezes a returned array that contains new objects", () => {
			const base = [freeze({a: {b: 1}}, true)]
			const next = produce(base, draft => [draft[0], {c: {d: 1}}])
			expectDeepFrozen(next)
			expect(next[0]).toBe(base[0])
		})

		it("deep freezes deleted then re-added keys", () => {
			const base = createFrozenBase()
			const next = produce(base, draft => {
				delete draft.byId.a
				draft.byId.a = {nested: {value: {replaced: true}}}
			})
			expectDeepFrozen(next)
		})

		it("keeps the original value when it is assigned back", () => {
			const base = createFrozenBase()
			const next = produce(base, draft => {
				draft.byId.a = {temp: {}}
				draft.byId.a = base.byId.a
				draft.byId.b.nested.value = 5
			})
			expectDeepFrozen(next)
			expect(next.byId.a).toBe(base.byId.a)
		})

		it("deep freezes the same new object assigned twice", () => {
			const base = createFrozenBase()
			const shared = {deep: {x: 1}}
			const next = produce(base, draft => {
				draft.byId.first = shared
				draft.items[0].shared = shared
			})
			expectDeepFrozen(next)
			expect(next.byId.first).toBe(next.items[0].shared)
		})

		it("deep freezes new values in maps", () => {
			const base = createFrozenBase()
			const next = produce(base, draft => {
				draft.map.set("z", {value: {deep: [{x: 1}]}})
				draft.map.get("x").value.deep = 10
				draft.map.delete("y")
			})
			expectDeepFrozen(next)
			expect(() => next.map.set("q", 1)).toThrow()
		})

		it("deep freezes new values in sets", () => {
			const base = createFrozenBase()
			const next = produce(base, draft => {
				draft.set.add({id: 3, inner: {v: {deep: 3}}})
				for (const entry of draft.set) {
					if (entry.id === 1) entry.inner.v = 10
				}
			})
			expectDeepFrozen(next)
			expect(next.set.size).toBe(3)
			expect(() => next.set.add(1)).toThrow()
		})

		it("deep freezes results from createDraft and finishDraft", () => {
			const base = createFrozenBase()
			const draft = createDraft(base)
			draft.items.push({id: 9, tags: [{g: {}}]})
			draft.byId.a.nested.value = 4
			const next = finishDraft(draft)
			expectDeepFrozen(next)
			expect(next.byId.b).toBe(base.byId.b)
		})

		it("deep freezes results that generate patches", () => {
			const base = createFrozenBase()
			const [next, patches] = produceWithPatches(base, draft => {
				draft.items.push({id: 9, tags: [{h: {}}]})
				draft.items[0].done = true
			})
			expectDeepFrozen(next)
			expect(patches.length).toBe(2)
		})

		it("stays deeply frozen across chained updates", () => {
			let state = createFrozenBase()
			const first = state.items[4]
			for (let i = 0; i < 10; i++) {
				state = produce(state, draft => {
					draft.items[i % 4].done = !draft.items[i % 4].done
					draft.items.push({id: 1000 + i, tags: [{i: {i}}]})
					draft.map.set("k" + i, {v: {i}})
					draft.set.add({id: 1000 + i, inner: {v: i}})
				})
				expectDeepFrozen(state)
			}
			expect(state.items[4]).toBe(first)
			expect(state.items.length).toBe(15)
		})

		it("deep freezes a base with unfrozen parts", () => {
			const frozenChild = freeze({x: {y: 1}}, true)
			const base = {frozenChild, plain: {x: {y: 1}}, list: [{z: {}}]}
			const next = produce(base, draft => {
				draft.list.push({w: {}})
			})
			expectDeepFrozen(next)
			expect(next.frozenChild).toBe(frozenChild)
			expect(next.plain).toBe(base.plain)
			expect(isFrozen(base)).toBe(false)
		})

		it("deep freezes an unfrozen child of a frozen base when it is modified", () => {
			const base = Object.freeze({child: {a: {b: 1}, c: {d: 1}}})
			const next = produce(base, draft => {
				draft.child.a.b = 2
			})
			expectDeepFrozen(next)
		})

		it("does not freeze symbol keyed values", () => {
			const base = createFrozenBase()
			const symbol = Symbol("test")
			const value = {x: 1}
			const next = produce(base, draft => {
				draft.byId[symbol] = value
			})
			expect(isFrozen(next.byId)).toBe(true)
			expect(isFrozen(value)).toBe(false)
		})

		it("does not freeze anything inside nested produce", () => {
			const base = createFrozenBase()
			const next = produce(base, draft => {
				const inner = produce({a: {}}, innerDraft => {
					innerDraft.b = {c: {}}
				})
				expect(isFrozen(inner)).toBe(false)
				expect(isFrozen(inner.b)).toBe(false)
				draft.inner = inner
			})
			expectDeepFrozen(next)
		})

		it("does not freeze when auto freeze is disabled", () => {
			setAutoFreeze(false)
			try {
				const base = {items: [{a: 1}], obj: {b: {}}}
				const next = produce(base, draft => {
					draft.items.push({c: {}})
					draft.obj.b.x = 1
				})
				expect(isFrozen(next)).toBe(false)
				expect(isFrozen(next.items)).toBe(false)
				expect(isFrozen(next.items[1])).toBe(false)
				expect(isFrozen(next.obj.b)).toBe(false)
			} finally {
				setAutoFreeze(true)
			}
		})
	})
}
