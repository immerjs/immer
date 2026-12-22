import {
	Immer,
	produce,
	current,
	isDraft,
	immerable,
	enableMapSet,
	enableArrayMethods
} from "../src/immer"
import {
	clearPlugin,
	DRAFT_STATE,
	getPlugin,
	PluginArrayMethods
} from "../src/internal"

enableMapSet()

describe("walkValue plain object and array fast paths", () => {
	for (const autoFreeze of [true, false]) {
		test(`unwraps nested drafts inside newly assigned arrays and objects (autoFreeze=${autoFreeze})`, () => {
			const {produce: prod} = new Immer({autoFreeze})
			const base = {
				keep: {v: 1},
				changed: {v: 2},
				out: null
			}
			const next = prod(base, draft => {
				draft.changed.v = 20
				const shared = {ref: draft.changed}
				draft.out = {
					arr: [shared, {unmod: draft.keep}, 42, null, "str"],
					again: shared,
					date: new Date(1000)
				}
			})
			expect(next.out.arr[0].ref).toEqual({v: 20})
			expect(isDraft(next.out.arr[0].ref)).toBe(false)
			expect(next.out.arr[1].unmod).toBe(base.keep)
			expect(next.out.again).toBe(next.out.arr[0])
			expect(next.out.date).toBeInstanceOf(Date)
			expect(Object.isFrozen(next.out)).toBe(autoFreeze)
			expect(Object.isFrozen(next.out.arr)).toBe(autoFreeze)
			expect(Object.isFrozen(next.out.date)).toBe(false)
		})

		test(`handles cyclic newly assigned objects containing drafts (autoFreeze=${autoFreeze})`, () => {
			const {produce: prod} = new Immer({autoFreeze})
			const base = {a: {n: 1}, box: null}
			const next = prod(base, draft => {
				draft.a.n = 2
				const cyc = {child: draft.a}
				cyc.self = cyc
				draft.box = cyc
			})
			expect(next.box.self).toBe(next.box)
			expect(next.box.child).toEqual({n: 2})
			expect(isDraft(next.box.child)).toBe(false)
		})

		test(`still replaces drafts when Object.prototype has enumerable properties (autoFreeze=${autoFreeze})`, () => {
			const {produce: prod} = new Immer({autoFreeze})
			Object.prototype.__immerTestProtoProp = {nested: 1}
			try {
				const base = {a: {v: 1}, out: null}
				const next = prod(base, draft => {
					draft.a.v = 2
					draft.out = {ref: draft.a}
				})
				expect(next.out.ref).toEqual({v: 2})
				expect(isDraft(next.out.ref)).toBe(false)
			} finally {
				delete Object.prototype.__immerTestProtoProp
			}
		})
	}
})

describe("fast-path invariants", () => {
	afterEach(() => {
		vi.restoreAllMocks()
		clearPlugin(PluginArrayMethods)
	})

	test("walkValue traverses plain objects without allocating Object.keys arrays", () => {
		const {produce: prod} = new Immer({autoFreeze: false})
		const base = {nested: {a: 1}, box: null}
		const spy = vi.spyOn(Object, "keys")
		const next = prod(base, draft => {
			draft.nested.a = 2
			draft.box = {x: 1, y: {z: 2}}
		})
		expect(next.box).toEqual({x: 1, y: {z: 2}})
		expect(spy).not.toHaveBeenCalled()
	})
})
