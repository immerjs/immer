"use strict"
import {vi} from "vitest"
import {
	Immer,
	applyPatches,
	current,
	nothing,
	original,
	isDraft,
	immerable,
	enablePatches,
	enableMapSet
} from "../src/immer"
import {each, shallowCopy, isEnumerable, DRAFT_STATE} from "../src/utils/common"

enableMapSet()
enablePatches()

vi.setConfig({
	testTimeout: 1000
})

runBaseTest("proxy (no freeze)", true, false)
runBaseTest("proxy (autofreeze)", true, true)
runBaseTest("proxy (autofreeze)(patch listener)", true, true, true)

function runBaseTest(name, autoFreeze, useListener) {
	const listener = useListener ? function() {} : undefined
	const {produce, produceWithPatches} = createPatchedImmer({
		autoFreeze
	})

	// When `useListener` is true, append a function to the arguments of every
	// uncurried `produce` call in every test. This makes tests easier to read.
	function createPatchedImmer(options) {
		const immer = new Immer(options)

		const {produce} = immer
		immer.produce = function(...args) {
			return typeof args[1] === "function" && args.length < 3
				? produce(...args, listener)
				: produce(...args)
		}

		return immer
	}

	describe("map issues " + name, () => {
		test("#472 ", () => {
			const project = produce(new Map(), draft => {
				draft.set("bar1", {blocked: false})
				draft.set("bar2", {blocked: false})
			})

			// Read before write -- no error
			produce(project, draft => {
				const bar1 = draft.get("bar1")
				const bar2 = draft.get("bar2")
				bar1.blocked = true
				bar2.blocked = true
			})

			// Read/write interleaved -- error
			produce(project, draft => {
				const bar1 = draft.get("bar1")
				bar1.blocked = true
				const bar2 = draft.get("bar2")
				bar2.blocked = true // TypeError: "blocked" is read-only
			})
		})

		test("#466 - setNoPatches", () => {
			const obj = {
				set: new Set()
			}

			const result = produceWithPatches(obj, draft => {
				draft.set.add("abc")
			})
			expect(result).toEqual([
				{set: new Set(["abc"])},
				[{op: "add", path: ["set", 0], value: "abc"}],
				[{op: "remove", path: ["set", 0], value: "abc"}]
			])
		})

		test("#466 - mapChangeBug ", () => {
			const obj = {
				map: new Map([
					[
						"a",
						new Map([
							["b", true],
							["c", true],
							["d", true]
						])
					],
					["b", new Map([["a", true]])],
					["c", new Map([["a", true]])],
					["d", new Map([["a", true]])]
				])
			}
			const result = produceWithPatches(obj, draft => {
				const aMap = draft.map.get("a")
				aMap.forEach((_, other) => {
					const otherMap = draft.map.get(other)
					otherMap.delete("a")
				})
			})
			expect(result).toEqual([
				{
					map: new Map([
						[
							"a",
							new Map([
								["b", true],
								["c", true],
								["d", true]
							])
						],
						["b", new Map()],
						["c", new Map()],
						["d", new Map()]
					])
				},
				[
					{
						op: "remove",
						path: ["map", "d", "a"]
					},
					{
						op: "remove",
						path: ["map", "c", "a"]
					},
					{
						op: "remove",
						path: ["map", "b", "a"]
					}
				],
				[
					{
						op: "add",
						path: ["map", "d", "a"],
						value: true
					},
					{
						op: "add",
						path: ["map", "c", "a"],
						value: true
					},
					{
						op: "add",
						path: ["map", "b", "a"],
						value: true
					}
				]
			])
		})

		test("#466 - mapChangeBug2 ", () => {
			const obj = {
				map: new Map([
					[
						"a",
						new Map([
							["b", true],
							["c", true],
							["d", true]
						])
					],
					["b", new Map([["a", true]])],
					["c", new Map([["a", true]])],
					["d", new Map([["a", true]])]
				])
			}
			const obj1 = produce(obj, draft => {})
			const [result, p, ip] = produceWithPatches(obj1, draft => {
				const aMap = draft.map.get("a")
				aMap.forEach((_, other) => {
					const otherMap = draft.map.get(other)
					otherMap.delete("a")
				})
			})
			expect(result).toEqual({
				map: new Map([
					[
						"a",
						new Map([
							["b", true],
							["c", true],
							["d", true]
						])
					],
					["b", new Map([])],
					["c", new Map([])],
					["d", new Map([])]
				])
			})
			expect(p).toEqual([
				{
					op: "remove",
					path: ["map", "d", "a"]
				},
				{
					op: "remove",
					path: ["map", "c", "a"]
				},
				{
					op: "remove",
					path: ["map", "b", "a"]
				}
			])
			expect(ip).toEqual([
				{
					op: "add",
					path: ["map", "d", "a"],
					value: true
				},

				{
					op: "add",
					path: ["map", "c", "a"],
					value: true
				},
				{
					op: "add",
					path: ["map", "b", "a"],
					value: true
				}
			])
		})

		test("#586", () => {
			const base = new Set([1, 2])
			const set = produce(base, draftSet => {
				debugger
				expect(Array.from(draftSet)).toEqual([1, 2])
				draftSet.add(3)
			})
			expect(Array.from(set).sort()).toEqual([1, 2, 3])
		})

		test("#627 - new map key with value=undefined", () => {
			const map = new Map()
			const map1 = produce(map, draft => {
				draft.set("key", undefined)
			})
			expect(map1.has("key")).toBe(true)
			expect(map1.get("key")).toBe(undefined)
		})

		test("#663 - clear map", () => {
			const map = new Map([
				["a", "b"],
				["b", "c"]
			])
			const result = produceWithPatches(map, draft => {
				draft.clear()
			})

			expect(result).toEqual([
				new Map(),
				[
					{op: "remove", path: ["a"]},
					{op: "remove", path: ["b"]}
				],
				[
					{op: "add", path: ["a"], value: "b"},
					{op: "add", path: ["b"], value: "c"}
				]
			])
		})

		test("clearing a Set before iteration skips the discarded entries", () => {
			const item = {id: 1}
			const base = new Set([item])
			const forEach = vi.spyOn(base, "forEach")
			const next = produce(base, draft => {
				draft.clear()
				expect(forEach).not.toHaveBeenCalled()
				expect(draft.has(item)).toBe(false)
				draft.add(item)
			})

			expect([...next]).toEqual([item])
			expect([...base]).toEqual([item])
		})

		test("a live Set iterator sees additions after clear", () => {
			const base = new Set([1, 2])
			const next = produce(base, draft => {
				const iterator = draft.values()
				expect(iterator.next().value).toBe(1)
				draft.clear()
				draft.add(3)
				expect([...iterator]).toEqual([3])
			})

			expect([...next]).toEqual([3])
			expect([...base]).toEqual([1, 2])
		})

		test("#680 - Clearing empty Set&Map should be noop", () => {
			const map = new Map()
			let result = produce(map, draft => {
				draft.clear()
			})
			expect(result).toBe(map)

			const set = new Set()
			result = produce(set, draft => {
				draft.clear()
			})
			expect(result).toBe(set)
		})

		test("#692 - idempotent plugin loading", () => {
			let mapType1
			produce(new Map(), draft => {
				mapType1 = draft.constructor
			})

			enableMapSet()
			let mapType2
			produce(new Map(), draft => {
				mapType2 = draft.constructor
			})
			expect(mapType1).toBe(mapType2)
		})

		test("#819 - Set with object maintains order when adding object", () => {
			const items = [
				{
					id: "a"
				},
				{
					id: "b"
				}
			]

			const set = new Set([items[0]])
			const newSet = produce(set, draft => {
				draft.add(items[1])
			})

			expect(Array.from(newSet)).toEqual([items[0], items[1]])
		})

		// More specific varaint of above test covering case of adding non-object item
		test("#819 - Set with object maintains order when adding string", () => {
			const items = [
				{
					id: "a"
				},
				"b"
			]

			const set = new Set([items[0]])
			const newSet = produce(set, draft => {
				draft.add(items[1])
			})

			expect(Array.from(newSet)).toEqual([items[0], items[1]])
		})

		it("IterableIterator should return itself", () => {
			const baseState = {
				map: new Map([1, 2, 3].map(i => [i, `Item ${i}`]))
			}

			produce(baseState, draft => {
				const it = draft.map.values()
				expect(it.next()).toEqual({value: "Item 1", done: false})

				const itOfIt = it[Symbol.iterator]()
				expect(itOfIt.next()).toEqual({value: "Item 2", done: false})
				expect(itOfIt).toBe(it)

				const it2 = draft.map.values()
				expect(it2.next()).toEqual({value: "Item 1", done: false})
			})
		})

		it("is compatible with ES2025 features", () => {
			const baseState = {
				map: new Map([1, 2, 3].map(i => [i, `Item ${i}`]))
			}

			const result = produce(baseState, draft => {
				draft.map = new Map(draft.map.entries().filter(([k]) => k % 2 === 1))
			})

			expect(result.map.keys().toArray()).toEqual([1, 3])
		})
	})
	describe("map upsert methods " + name, () => {
		test("getOrInsert reads existing keys and inserts missing ones", () => {
			const base = new Map([
				["a", 1],
				["u", undefined]
			])
			const [result, patches] = produceWithPatches(base, draft => {
				expect(draft.getOrInsert("a", 9)).toBe(1)
				expect(draft.getOrInsert("u", 9)).toBe(undefined)
				expect(draft.getOrInsert("b", 2)).toBe(2)
				expect(draft.getOrInsert("b", 3)).toBe(2)
				expect(draft.has("b")).toBe(true)
				expect(draft.get("b")).toBe(2)
			})
			expect(Array.from(result)).toEqual([
				["a", 1],
				["u", undefined],
				["b", 2]
			])
			expect(patches).toEqual([{op: "add", path: ["b"], value: 2}])
			expect(Array.from(base)).toEqual([
				["a", 1],
				["u", undefined]
			])
		})

		test("getOrInsert returns a draft of an existing object value", () => {
			const base = new Map([["a", {n: 1}]])
			const fallback = {n: 9}
			const result = produce(base, draft => {
				const value = draft.getOrInsert("a", fallback)
				expect(isDraft(value)).toBe(true)
				value.n++
			})
			expect(result.get("a")).toEqual({n: 2})
			expect(base.get("a")).toEqual({n: 1})
			expect(fallback).toEqual({n: 9})
		})

		test("getOrInsertComputed only calls the callback for missing keys", () => {
			const base = new Map([["a", {n: 1}]])
			const calls = []
			const [result, patches] = produceWithPatches(base, draft => {
				const existing = draft.getOrInsertComputed("a", key => {
					calls.push(key)
					return {n: 9}
				})
				expect(isDraft(existing)).toBe(true)
				existing.n++
				const inserted = draft.getOrInsertComputed(-0, function (key) {
					calls.push({
						argc: arguments.length,
						thisValue: this,
						positiveZero: Object.is(key, 0)
					})
					return "zero"
				})
				expect(inserted).toBe("zero")
				expect(draft.get(0)).toBe("zero")
			})
			expect(calls).toEqual([
				{argc: 1, thisValue: undefined, positiveZero: true}
			])
			expect(Array.from(result)).toEqual([
				["a", {n: 2}],
				[0, "zero"]
			])
			expect(patches).toEqual([
				{op: "replace", path: ["a", "n"], value: 2},
				{op: "add", path: [0], value: "zero"}
			])
		})

		test("getOrInsertComputed stores the computed value over a reentrant set", () => {
			const result = produce(new Map(), draft => {
				expect(
					draft.getOrInsertComputed("c", key => {
						draft.set(key, 7)
						return 8
					})
				).toBe(8)
				expect(draft.get("c")).toBe(8)
			})
			expect(Array.from(result)).toEqual([["c", 8]])
		})

		test("getOrInsertComputed inserts nothing when the callback throws", () => {
			const base = new Map([["a", 1]])
			const result = produce(base, draft => {
				expect(() =>
					draft.getOrInsertComputed("b", () => {
						throw new Error("boom")
					})
				).toThrow("boom")
				expect(draft.has("b")).toBe(false)
			})
			expect(result).toBe(base)
		})

		test("getOrInsertComputed validates the callback before lookup", () => {
			produce(new Map([["a", 1]]), draft => {
				expect(() => draft.getOrInsertComputed("a", null)).toThrow(TypeError)
				expect(() => draft.getOrInsertComputed("b", 1)).toThrow(TypeError)
				expect(draft.has("b")).toBe(false)
			})
		})

		test("upsert methods throw on a revoked draft", () => {
			let revoked
			produce(new Map(), draft => {
				revoked = draft
			})
			expect(() => revoked.getOrInsert("a", 1)).toThrow(
				global.USES_BUILD ? "minified error nr: 3" : "revoked"
			)
			expect(() => revoked.getOrInsertComputed("a", () => 1)).toThrow(
				global.USES_BUILD ? "minified error nr: 3" : "revoked"
			)
		})

		it("keeps the same Map when NaN is replaced by NaN", () => {
			const base = {map: new Map([["a", NaN]])}
			expect(
				produce(base, draft => {
					draft.map.set("a", NaN)
				})
			).toBe(base)

			const next = produce(base, draft => {
				draft.map.set("a", 1)
			})
			expect(next.map.get("a")).toBe(1)
		})
	})

	describe("set issues " + name, () => {
		test.each(["delete", "clear"])(
			"edits to a Set entry added back after %s leave the base unchanged",
			remove => {
				const base = new Set([{done: false}])
				const next = produce(base, draft => {
					const [item] = current(draft)
					if (remove === "delete") draft.delete(item)
					else draft.clear()
					draft.add(item)
					expect(draft.has(item)).toBe(true)
					for (const entry of draft) entry.done = true
					expect(item.done).toBe(false)
				})

				expect([...base]).toEqual([{done: false}])
				expect([...next]).toEqual([{done: true}])
			}
		)

		test.each(["before", "after"])(
			"restoring a saved Set draft %s removing its replacement keeps original lookup",
			when => {
				const item = {count: 0}
				const next = produce(new Set([item]), draft => {
					const [saved] = draft
					saved.count++
					draft.clear()
					draft.add(item)
					expect(draft.has(saved)).toBe(false)
					if (when === "before") draft.add(saved)
					expect(draft.delete(item)).toBe(true)
					if (when === "after") draft.add(saved)
					expect(draft.has(item)).toBe(true)
					draft.add(item)
					expect([...draft]).toEqual([saved])
					expect(draft.delete(item)).toBe(true)
					expect(draft.has(item)).toBe(false)
					draft.add(saved)
					expect(draft.delete(item)).toBe(true)
				})

				expect(next.size).toBe(0)
				expect(item.count).toBe(0)
			}
		)

		test("adding the original Set entry back discards its previous edits", () => {
			const base = new Set([{count: 0}])
			const next = produce(base, draft => {
				const [item] = original(draft)
				for (const entry of draft) entry.count = 10
				draft.delete(item)
				draft.add(item)
				for (const entry of draft) entry.count++
			})

			expect([...base]).toEqual([{count: 0}])
			expect([...next]).toEqual([{count: 1}])
		})

		test("replays edits to a re-added Set entry without a prototype", () => {
			const item = Object.assign(Object.create(null), {done: false})
			const base = new Set([item])
			const [next, patches] = produceWithPatches(base, draft => {
				draft.clear()
				draft.add(item)
				for (const entry of draft) entry.done = true
			})

			expect(item.done).toBe(false)
			expect([...next]).toEqual([{done: true}])
			expect(applyPatches(base, patches)).toEqual(next)
		})

		test("#819.A - maintains order when adding", () => {
			const objs = [
				"a",
				{
					id: "b"
				}
			]

			const set = new Set([objs[0]])
			const newSet = produce(set, draft => {
				draft.add(objs[1])
			})

			// passes
			expect(Array.from(newSet)).toEqual([objs[0], objs[1]])
		})

		test("#819.B - maintains order when adding", () => {
			const objs = [
				{
					id: "a"
				},
				"b"
			]

			const set = new Set([objs[0]])
			const newSet = produce(set, draft => {
				draft.add(objs[1])
			})

			expect(Array.from(newSet)).toEqual([objs[0], objs[1]])
		})

		test("reading (but not modifying) a nested object inside a Set does not leak the copy", () => {
			const untouched = {nested: {a: 1}}
			const base = new Set([untouched, {x: 1}])
			const next = produce(base, draft => {
				for (const v of draft) {
					if (v.nested) {
						// Read only - creates a child draft (and a stray copy_
						// on the parent) but modifies nothing
						expect(v.nested.a).toBe(1)
					} else {
						v.x = 2
					}
				}
			})
			expect(next).not.toBe(base)
			const finalUntouched = Array.from(next).find(v => v.nested)
			expect(finalUntouched).toBe(untouched)
			expect(finalUntouched.nested.a).toBe(1)
			expect(isDraft(finalUntouched.nested)).toBe(false)
		})
	})
}

// Bug reproduction: DraftSet leakage when placed in new object and set into Map
// This bug occurs when a plain object containing a draft Set is set into a DraftMap
describe("RTK-5159: DraftSet leakage in Map", () => {
	const {produce} = new Immer({autoFreeze: true})

	test("DraftSet should not leak when placed in new object and set into Map", () => {
		const baseState = {
			map: new Map([["key1", {users: new Set()}]])
		}

		// First produce: add a user
		const state1 = produce(baseState, draft => {
			const entry = draft.map.get("key1")
			entry.users.add({name: "user1"})
		})

		// Second produce: create new object with existing Set and set into Map
		const state2 = produce(state1, draft => {
			const existingUsers = draft.map.get("key1")?.users ?? new Set()
			const newEntry = {users: existingUsers} // New plain object with existing draft Set
			draft.map.set("key1", newEntry)
			newEntry.users.add({name: "user2"})
		})

		// Should not throw "Cannot use a proxy that has been revoked"
		const users = state2.map.get("key1").users

		expect(users).toBeInstanceOf(Set)
		expect([...users].map(u => u.name)).toEqual(["user1", "user2"])
	})

	test("DraftSet in new object set into Map should finalize correctly", () => {
		const baseState = {
			map: new Map([["key1", {items: new Set([1, 2, 3])}]])
		}

		const result = produce(baseState, draft => {
			const existingItems = draft.map.get("key1").items
			// Create a new plain object containing the draft Set
			const newEntry = {items: existingItems, extra: "data"}
			draft.map.set("key1", newEntry)
			newEntry.items.add(4)
		})

		// Verify the result is properly finalized (not a draft/proxy)
		const items = result.map.get("key1").items
		expect(items).toBeInstanceOf(Set)
		expect([...items]).toEqual([1, 2, 3, 4])
		expect(result.map.get("key1").extra).toBe("data")
	})

	// Test for DraftSet.add() with non-draft object containing nested draft
	// This covers the handleCrossReference() call in DraftSet.add()
	test("DraftSet.add() should handle non-draft object containing nested draft", () => {
		const baseState = {
			items: [{id: 1, name: "item1"}],
			itemSet: new Set()
		}

		const result = produce(baseState, draft => {
			// Get a draft of an existing item
			const draftItem = draft.items[0]
			// Create a new plain object that contains the draft
			const wrapper = {item: draftItem, extra: "wrapper data"}
			// Add the non-draft wrapper (containing a draft) to the Set
			draft.itemSet.add(wrapper)
			// Modify the draft item after adding
			draftItem.name = "modified"
		})

		// The wrapper should be finalized correctly
		const addedItems = [...result.itemSet]
		expect(addedItems).toHaveLength(1)
		expect(addedItems[0].item.id).toBe(1)
		expect(addedItems[0].item.name).toBe("modified")
		expect(addedItems[0].extra).toBe("wrapper data")
		// Verify it's not a proxy
		expect(() => JSON.stringify(result)).not.toThrow()
	})

	test("DraftSet.add() should handle deeply nested drafts in plain objects", () => {
		const baseState = {
			nested: {
				deep: {
					value: "original"
				}
			},
			mySet: new Set()
		}

		const result = produce(baseState, draft => {
			// Get a draft of a deeply nested object
			const deepDraft = draft.nested.deep
			// Create a plain object hierarchy containing the draft
			const wrapper = {
				level1: {
					level2: {
						draftRef: deepDraft
					}
				}
			}
			// Add to Set
			draft.mySet.add(wrapper)
			// Modify the draft
			deepDraft.value = "modified"
		})

		const items = [...result.mySet]
		expect(items).toHaveLength(1)
		expect(items[0].level1.level2.draftRef.value).toBe("modified")
		// Should not throw when accessing
		expect(() => JSON.stringify(result)).not.toThrow()
	})
})

describe("Map upsert methods on runtimes without them", () => {
	const upsertMethods = ["getOrInsert", "getOrInsertComputed"]

	test("are still available on drafts and guarded on frozen Maps", async () => {
		const descriptors = upsertMethods.map(method =>
			Object.getOwnPropertyDescriptor(Map.prototype, method)
		)
		upsertMethods.forEach(method => delete Map.prototype[method])
		vi.resetModules()
		try {
			const immer = await import("../src/immer")
			immer.enableMapSet()
			const result = immer.produce(new Map([["a", 1]]), draft => {
				expect(draft.getOrInsert("a", 9)).toBe(1)
				expect(draft.getOrInsertComputed("b", () => 2)).toBe(2)
			})
			expect(Array.from(result)).toEqual([
				["a", 1],
				["b", 2]
			])
			expect(Object.isFrozen(result)).toBe(true)
			expect(() => result.getOrInsert("c", 3)).toThrow()
			expect(() => result.getOrInsertComputed("c", () => 3)).toThrow()
		} finally {
			upsertMethods.forEach((method, i) => {
				if (descriptors[i])
					Object.defineProperty(Map.prototype, method, descriptors[i])
			})
			vi.resetModules()
		}
	})
})
