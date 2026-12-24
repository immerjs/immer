"use strict"
import {
	Immer,
	createDraft,
	enableMapSet,
	finishDraft,
	isDraft,
	original
} from "../src/immer"

enableMapSet()

const methods = [
	"union",
	"intersection",
	"difference",
	"symmetricDifference",
	"isSubsetOf",
	"isSupersetOf",
	"isDisjointFrom"
]
const unwrap = value => (isDraft(value) ? original(value) : value)

// The composition methods are only available in newer runtimes (ES2025)
describe.runIf(Set.prototype.union).each([true, false])(
	"Set composition methods on drafts (autoFreeze=%s)",
	autoFreeze => {
		const {produce} = new Immer({autoFreeze})
		const [a, b, c] = [{id: "a"}, {id: "b"}, {id: "c"}]
		const pairs = [
			[
				[1, 2],
				[2, 3]
			],
			[
				[a, b],
				[b, c]
			],
			[[a], [a, b]],
			[[a, b], [a]],
			[[a], [c]],
			[[], [a]]
		]

		describe.each(methods)("%s", method => {
			it.each(pairs)("matches the native method", (left, right) => {
				const expected = new Set(left)[method](new Set(right))
				const check = result =>
					expect(
						typeof result === "boolean" ? result : [...result].map(unwrap)
					).toEqual(typeof expected === "boolean" ? expected : [...expected])

				const base = {left: new Set(left), right: new Set(right)}
				produce(base, draft => {
					check(draft.left[method](new Set(right)))
					check(draft.left[method](new Map(right.map(key => [key, 1]))))
					// Both sides now hold different drafts of the same objects
					check(draft.left[method](draft.right))
				})
			})

			it("throws on arguments that are not set-like", () => {
				produce(new Set([1]), draft => {
					for (const arg of [undefined, null, 5, {}, [1]])
						expect(() => draft[method](arg)).toThrow(TypeError)
				})
			})
		})

		it("sees values that were added, deleted and modified", () => {
			produce({set: new Set([a, b])}, draft => {
				for (const item of draft.set) item.seen = true
				draft.set.delete([...draft.set][0])
				draft.set.add(c)
				const result = draft.set.intersection(new Set([a, b, c]))
				expect([...result].map(unwrap)).toEqual([b, c])
			})
		})

		it("returns editable drafts that can be stored in the result", () => {
			const base = {set: new Set([a, b]), selected: null}
			const next = produce(base, draft => {
				draft.selected = draft.set.intersection(new Set([b]))
				for (const item of draft.selected) item.done = true
			})
			expect([...next.selected]).toEqual([{id: "b", done: true}])
			expect([...next.set]).toEqual([{id: "a"}, {id: "b", done: true}])
			expect(isDraft([...next.selected][0])).toBe(false)
			expect(b).toEqual({id: "b"})
		})

		it("matches original objects in a nested producer", () => {
			produce({set: new Set([a])}, draft => {
				produce(draft.set, nested => {
					expect(nested.intersection(new Set([a])).size).toBe(1)
				})
			})
		})

		it("supports set-like objects whose keys() returns a non-iterable iterator", () => {
			const makeSetLike = items => ({
				size: items.length,
				has(value) {
					return items.includes(value)
				},
				keys() {
					let i = 0
					return {
						next() {
							return i < items.length
								? {value: items[i++], done: false}
								: {value: undefined, done: true}
						}
					}
				}
			})

			const base = {left: new Set([a, b])}
			for (const method of methods) {
				const expected = new Set([a, b])[method](makeSetLike([b, c]))
				produce(base, draft => {
					const result = draft.left[method](makeSetLike([b, c]))
					expect(
						typeof result === "boolean" ? result : [...result].map(unwrap)
					).toEqual(typeof expected === "boolean" ? expected : [...expected])
				})
			}
		})

		it("supports infinite set-like objects without calling keys()", () => {
			const evens = {
				size: Infinity,
				has: n => typeof n === "number" && n % 2 === 0,
				keys() {
					throw new Error("should not be called")
				}
			}

			produce(new Set([1, 2, 3, 4]), draft => {
				expect([...draft.intersection(evens)]).toEqual([2, 4])
				expect([...draft.difference(evens)]).toEqual([1, 3])
				expect(draft.isSubsetOf(evens)).toBe(false)
				expect(draft.isDisjointFrom(evens)).toBe(false)
			})
		})

		it("forwards iterator return() on early exit", () => {
			let closed = false
			const items = [1, 2, 3]
			const setLike = {
				size: items.length,
				has: v => items.includes(v),
				keys() {
					let i = 0
					return {
						next() {
							return i < items.length
								? {value: items[i++], done: false}
								: {value: undefined, done: true}
						},
						return() {
							closed = true
							return {value: undefined, done: true}
						}
					}
				}
			}

			// Larger receiver makes ES2025 isDisjointFrom iterate setLike.keys()
			produce(new Set([2, 10, 20, 30]), draft => {
				expect(draft.isDisjointFrom(setLike)).toBe(false)
			})
			expect(closed).toBe(true)
		})

		it("throws TypeError on set-like objects missing has", () => {
			const invalid = {
				size: 0,
				keys: () => [][Symbol.iterator]()
			}
			produce(new Set([1]), draft => {
				expect(() => draft.union(invalid)).toThrow(TypeError)
			})
		})

		it("throws revoked draft error when called on a revoked DraftSet", () => {
			const draft = createDraft(new Set([1]))
			finishDraft(draft)
			expect(() => draft.union(null)).toThrow(/revoked/i)
		})
	}
)
