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

const isProd = process.env.NODE_ENV === "production"

describe("proxy get trap deferred isDraftable and baseIsDraft_", () => {
	test("returns newly assigned draftable objects directly and caches base child drafts", () => {
		class NonDraftable {
			constructor(v) {
				this.v = v
			}
		}
		const nd = new NonDraftable(5)
		const base = {a: {x: 1}, nd}
		produce(base, draft => {
			const fresh = {y: 2}
			draft.fresh = fresh
			expect(draft.fresh).toBe(fresh)
			expect(isDraft(draft.fresh)).toBe(false)
			const d1 = draft.a
			const d2 = draft.a
			expect(d1).toBe(d2)
			expect(isDraft(d1)).toBe(true)
			expect(draft.nd).toBe(nd)
		})
	})

	test("nested produce using outer draft as base reads through peek cleanly", () => {
		const base = {a: {x: 1}, b: {y: 2}}
		const result = produce(base, outer => {
			outer.a.x = 10
			const innerResult = produce(outer, inner => {
				expect(inner.a.x).toBe(10)
				inner.a.x = 20
				inner.b.y = 30
			})
			expect(innerResult).toEqual({a: {x: 20}, b: {y: 30}})
			expect(outer.a.x).toBe(10)
			expect(outer.b.y).toBe(2)
		})
		expect(result).toEqual({a: {x: 10}, b: {y: 2}})
	})
})

describe("arrayMethods own-property fast path and non-mutating interceptors", () => {
	beforeEach(() => enableArrayMethods())
	afterEach(() => clearPlugin(PluginArrayMethods))

	test("preserves own properties shadowing array method names", () => {
		const customFind = () => "custom"
		const arr = [{id: 1}, {id: 2}]
		arr.find = customFind
		produce({items: arr}, draft => {
			expect(draft.items.find).toBe(customFind)
			expect(draft.items.find()).toBe("custom")
		})
	})

	test("non-mutating methods return drafts and do not leak operationMethod state", () => {
		const base = {
			items: [
				{id: 1, active: true},
				{id: 2, active: false},
				{id: 3, active: true}
			]
		}
		const next = produce(base, draft => {
			const active = draft.items.filter(item => item.active)
			expect(active.length).toBe(2)
			expect(isDraft(active[0])).toBe(true)
			// Mutating through filtered draft and direct index access after filter
			active[0].active = false
			draft.items[1].active = true
			// Mutating method after non-mutating method works cleanly
			draft.items.sort((a, b) => b.id - a.id)
		})
		expect(next.items).toEqual([
			{id: 3, active: true},
			{id: 2, active: true},
			{id: 1, active: false}
		])
		expect(next.items.every(it => !isDraft(it))).toBe(true)
	})
})

describe("fast-path invariants", () => {
	afterEach(() => {
		vi.restoreAllMocks()
		clearPlugin(PluginArrayMethods)
	})

	test("objectTraps.get skips isDraftable prototype check for newly assigned objects", () => {
		const base = {added: null}
		let protoReads = 0
		const fresh = new Proxy(
			{x: 1},
			{
				getPrototypeOf(t) {
					protoReads++
					return Reflect.getPrototypeOf(t)
				}
			}
		)
		produce(base, draft => {
			draft.added = fresh
			const before = protoReads
			expect(draft.added.x).toBe(1)
			expect(draft.added.x).toBe(1)
			expect(protoReads).toBe(before)
		})
	})

	test("objectTraps.get caches baseIsDraft_ instead of probing base[DRAFT_STATE] on every read", () => {
		let draftStateReads = 0
		class Tracked {
			constructor() {
				this[immerable] = true
				this.a = {x: 1}
				this.b = {x: 2}
				this.c = {x: 3}
			}
			get [DRAFT_STATE]() {
				draftStateReads++
				return undefined
			}
		}
		const base = new Tracked()
		produce(base, draft => {
			const readsAtEntry = draftStateReads
			expect(draft.a.x).toBe(1)
			expect(draft.b.x).toBe(2)
			expect(draft.c.x).toBe(3)
			expect(draftStateReads).toBe(readsAtEntry)
		})
	})

	// Spies on the plugin from the source registry, which the production bundle doesn't share
	test.skipIf(isProd)(
		"arrayMethods plugin skips isArrayOperationMethod on own indices and omits operationMethod on non-mutating calls",
		() => {
			enableArrayMethods()
			const plugin = getPlugin(PluginArrayMethods)
			const base = {items: [{id: 1}, {id: 2}]}
			produce(base, draft => {
				const spy = vi.spyOn(plugin, "isArrayOperationMethod")
				expect(draft.items[0].id).toBe(1)
				expect(draft.items[1].id).toBe(2)
				expect(spy).not.toHaveBeenCalled()

				let opDuringFilter = "unset"
				const matched = draft.items.filter(item => {
					opDuringFilter = draft.items[DRAFT_STATE].operationMethod
					return item.id === 1
				})
				expect(matched.length).toBe(1)
				expect(opDuringFilter).toBeUndefined()
			})
		}
	)
})
