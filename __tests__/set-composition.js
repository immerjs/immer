"use strict"
import {Immer, enableMapSet, isDraft, original} from "../src/immer"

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
	}
)
