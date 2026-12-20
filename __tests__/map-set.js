"use strict"
import {vi} from "vitest"
import {
	Immer,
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
	describe("set issues " + name, () => {
		it("uses the current draft contents for native Set operations", () => {
			const base = new Set(["a", "b"])
			const other = new Set(["b", "c"])
			const next = produce(base, draft => draft.union(other))
			expect(next).toBeInstanceOf(Set)
			expect(isDraft(next)).toBe(false)
			expect([...next]).toEqual(["a", "b", "c"])
			expect([...base]).toEqual(["a", "b"])
			expect([...other]).toEqual(["b", "c"])

			produce(base, draft => {
				draft.delete("b")
				draft.add("c")
				expect([...draft.union(other)]).toEqual(["a", "c", "b"])
				expect([...draft.intersection(other)]).toEqual(["c"])
				expect([...draft.difference(other)]).toEqual(["a"])
				expect([...draft.symmetricDifference(other)]).toEqual(["a", "b"])
				expect(draft.isSubsetOf(other)).toBe(false)
				expect(draft.isSupersetOf(new Set(["a", "c"]))).toBe(true)
				expect(draft.isDisjointFrom(other)).toBe(false)
			})
		})

		it("supports native Set operations with another DraftSet operand", () => {
			const state = {
				left: new Set(["a", "b"]),
				right: new Set(["b", "c"])
			}
			produce(state, draft => {
				draft.left.delete("a")
				draft.left.add("c")
				draft.right.delete("c")
				draft.right.add("d")

				expect([...draft.left.union(draft.right)]).toEqual(["b", "c", "d"])
				expect([...draft.left.intersection(draft.right)]).toEqual(["b"])
				expect([...draft.left.difference(draft.right)]).toEqual(["c"])
				expect([...draft.left.symmetricDifference(draft.right)]).toEqual([
					"c",
					"d"
				])
				expect(draft.left.isSubsetOf(draft.right)).toBe(false)
				expect(draft.left.isSupersetOf(new Set(["b"]))).toBe(true)
				expect(draft.left.isDisjointFrom(draft.right)).toBe(false)
				expect(draft.right.isSubsetOf(draft.left)).toBe(false)
				expect(new Set(["b"]).isSubsetOf(draft.left)).toBe(true)
				expect(draft.left.isDisjointFrom(new Set(["z"]))).toBe(true)
			})
		})

		it("matches original Set members but exposes their drafts", () => {
			const item = {id: 1}
			const base = new Set([item])
			const other = new Set([item])
			const next = produce(base, draft => {
				expect(draft.has(item)).toBe(true)
				expect(draft.isDisjointFrom(other)).toBe(false)
				const [shared] = draft.intersection(other)
				expect(shared).toBe([...draft][0])
				expect(shared).not.toBe(item)
				expect(draft.isSubsetOf(new Set([shared]))).toBe(true)
				expect(draft.isSupersetOf(other)).toBe(true)
				expect(draft.union(other).size).toBe(1)
				expect(draft.union(other).has(shared)).toBe(true)
				expect(draft.difference(other).size).toBe(0)
				expect(draft.symmetricDifference(other).size).toBe(0)
				shared.id = 2
			})
			expect([...next]).toEqual([{id: 2}])
			expect(item.id).toBe(1)
		})

		it("matches set-like operands keyed by a draft or its original", () => {
			const item = {id: 1}
			produce(new Set([item]), draft => {
				const members = new Set(draft)
				const other = {
					size: members.size,
					has: key => members.has(key),
					keys: () => members.keys()
				}
				expect(draft.isSubsetOf(other)).toBe(true)
				expect(draft.intersection(other).size).toBe(1)
				expect(draft.difference(new Map([[item, true]])).size).toBe(0)

				// A keys() iterator does not have to be iterable itself.
				let index = 0
				const iteratorOnly = {
					size: 1,
					has: key => key === item,
					keys: () => ({
						next: () =>
							index++ === 0
								? {done: false, value: item}
								: {done: true, value: undefined}
					})
				}
				expect(draft.union(iteratorOnly).size).toBe(1)
				expect(draft.isSubsetOf(iteratorOnly)).toBe(true)
			})
		})

		it("matches shared originals across two draft Sets", () => {
			const item = {id: 1}
			const extra = {id: 2}
			produce({left: new Set(), right: new Set([item])}, draft => {
				draft.left.add(item)
				const union = draft.left.union(draft.right)
				expect(union.size).toBe(1)
				expect([...union][0]).toBe(item)
				expect(draft.left.symmetricDifference(draft.right).size).toBe(0)
				expect(draft.left.isSubsetOf(draft.right)).toBe(true)
				expect(draft.left.isSupersetOf(draft.right)).toBe(true)
				expect(draft.left.isDisjointFrom(draft.right)).toBe(false)
				const intersection = draft.left.intersection(draft.right)
				expect(intersection.size).toBe(1)
				expect([...intersection][0]).toBe(item)
				expect(draft.left.difference(draft.right).size).toBe(0)

				// Receiver larger than operand exercises the other.keys() branch
				draft.left.add(extra)
				const largerIntersection = draft.left.intersection(draft.right)
				expect(largerIntersection.size).toBe(1)
				expect([...largerIntersection][0]).toBe(item)
				const largerDiff = draft.left.difference(draft.right)
				expect(largerDiff.size).toBe(1)
				expect([...largerDiff][0]).toBe(extra)
				expect(draft.left.isDisjointFrom(draft.right)).toBe(false)

				const [rightDraft] = draft.right
				const reverseUnion = [...draft.right.union(draft.left)]
				expect(reverseUnion).toHaveLength(2)
				expect(reverseUnion[0]).toBe(rightDraft)
				expect(reverseUnion[1]).toBe(extra)
				expect(draft.left.isSupersetOf(new Set([rightDraft, item]))).toBe(false)
				expect(draft.left.union(new Set([rightDraft, item])).size).toBe(3)
			})

			produce({left: new Set([item]), right: new Set([item])}, draft => {
				const [leftDraft] = draft.left
				const [rightDraft] = draft.right
				const union = draft.left.union(draft.right)
				expect(union.size).toBe(1)
				expect([...union][0]).toBe(leftDraft)
				expect(draft.left.symmetricDifference(draft.right).size).toBe(0)
				expect(draft.left.isSubsetOf(draft.right)).toBe(true)
				expect(draft.left.isSupersetOf(draft.right)).toBe(true)
				expect(draft.left.isDisjointFrom(draft.right)).toBe(false)
				expect([...draft.left.intersection(draft.right)]).toEqual([leftDraft])
				expect(draft.left.difference(draft.right).size).toBe(0)
				expect(draft.left.isSubsetOf(new Set([rightDraft]))).toBe(false)
				expect(draft.left.isSupersetOf(new Set([rightDraft]))).toBe(false)

				// Receiver larger than operand when both sets hold their own drafts
				draft.left.add(extra)
				const largerIntersection = draft.left.intersection(draft.right)
				expect(largerIntersection.size).toBe(1)
				expect([...largerIntersection][0]).toBe(leftDraft)
				const largerDiff = draft.left.difference(draft.right)
				expect(largerDiff.size).toBe(1)
				expect([...largerDiff][0]).toBe(extra)
				expect(draft.left.isDisjointFrom(draft.right)).toBe(false)
				draft.left.delete(extra)

				// Delete without re-adding must not resurrect the stale draft entry
				draft.left.delete(item)
				const afterDeleteDraft = draft.left.union(draft.right)
				expect(afterDeleteDraft.size).toBe(1)
				expect([...afterDeleteDraft][0]).toBe(rightDraft)
				const afterDeleteRaw = draft.left.union(new Set([item]))
				expect(afterDeleteRaw.size).toBe(1)
				expect([...afterDeleteRaw][0]).toBe(item)

				draft.left.add(item)
				const readdedUnion = draft.left.union(draft.right)
				expect(readdedUnion.size).toBe(1)
				expect([...readdedUnion][0]).toBe(item)
				expect(draft.left.symmetricDifference(draft.right).size).toBe(0)
			})
		})

		it("preserves native GetSetRecord validation, self-operations, and revoked checks", () => {
			const item = {id: 1}
			let revokedDraft
			produce(new Set([item]), draft => {
				revokedDraft = draft
				const [entry] = draft
				expect([...draft.union(draft)]).toEqual([entry])
				expect(draft.symmetricDifference(draft).size).toBe(0)
				expect(draft.isSubsetOf(draft)).toBe(true)
				expect(draft.isSupersetOf(draft)).toBe(true)
				expect(draft.isDisjointFrom(draft)).toBe(false)

				let hasCalls = 0
				let keysCalls = 0
				const spyOperand = {
					size: 1,
					has(key) {
						hasCalls++
						return key === item
					},
					keys() {
						keysCalls++
						return [item].values()
					}
				}
				expect(draft.union(spyOperand).size).toBe(1)
				expect(hasCalls).toBe(0)
				expect(keysCalls).toBe(1)
				expect(draft.isSubsetOf(spyOperand)).toBe(true)
				expect(keysCalls).toBe(1)

				expect(() => draft.union(null)).toThrow(TypeError)
				expect(() => draft.intersection(1)).toThrow(TypeError)
				expect(() =>
					draft.union({
						size: -1,
						get has() {
							throw new Error("has getter should not run")
						},
						keys() {}
					})
				).toThrow(RangeError)

				let sizeReads = 0
				expect(() =>
					draft.difference({
						get size() {
							sizeReads++
							return 1
						},
						has: null,
						get keys() {
							throw new Error("keys getter should not run")
						}
					})
				).toThrow(TypeError)
				expect(sizeReads).toBe(1)
			})

			expect(() => revokedDraft.union(new Set())).toThrow()
			produce(new Set(), draft => {
				expect(() => draft.union(revokedDraft)).toThrow()
				expect(() => draft.intersection(revokedDraft)).toThrow()
			})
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
