import {
	Immer,
	current,
	enableArrayMethods,
	enableMapSet,
	isDraft
} from "../src/immer"

enableArrayMethods()
enableMapSet()

describe.each([true, false])(
	"draft relocation (autoFreeze: %s)",
	autoFreeze => {
		const {produce} = new Immer({autoFreeze})

		test("a draft captured by a getter during the parent copy is finalized", () => {
			let captured
			const base = {
				item: {id: 2},
				get second() {
					return captured
				}
			}
			const next = produce(base, draft => {
				captured = draft.item
				draft.item = {id: 3}
			})
			expect(next.item.id).toBe(3)
			expect(next.second.id).toBe(2)
		})

		test("a modified draft captured by a getter during the parent copy is finalized", () => {
			let captured
			const base = {
				item: {id: 2},
				get second() {
					return captured
				}
			}
			const next = produce(base, draft => {
				captured = draft.item
				captured.id = 5
				draft.item = {id: 3}
			})
			expect(next.item.id).toBe(3)
			expect(next.second.id).toBe(5)
		})

		test("a draft moved to a sibling key, then overwritten at its original key", () => {
			const next = produce({a: {id: 1}, b: null}, draft => {
				const a = draft.a
				a.id++
				draft.b = a
				draft.a = {id: 9}
			})
			expect(next.a.id).toBe(9)
			expect(next.b.id).toBe(2)
		})

		test("an unmodified draft moved to a sibling key, then overwritten", () => {
			const next = produce({a: {id: 1}, b: null}, draft => {
				draft.b = draft.a
				draft.a = null
			})
			expect(next.a).toBe(null)
			expect(next.b.id).toBe(1)
		})

		test("a draft moved to another array index, then overwritten", () => {
			const next = produce([{id: 1}, {id: 2}, null], draft => {
				const first = draft[0]
				first.id++
				draft[2] = first
				draft[0] = null
			})
			expect(next[0]).toBe(null)
			expect(next[2].id).toBe(2)
			expect(next[1].id).toBe(2)
		})

		test("drafts swapped by sort() are finalized", () => {
			const next = produce([{id: 2}, {id: 1}], draft => {
				draft[0].id = 20
				draft[1].id = 10
				draft.sort((x, y) => x.id - y.id)
			})
			expect(next.map(x => x.id)).toEqual([10, 20])
		})

		test("a draft referenced from two sibling keys, then overwritten at its original key", () => {
			const next = produce({a: {id: 1}, b: null, c: null}, draft => {
				const a = draft.a
				a.id++
				draft.b = a
				draft.c = a
				draft.a = {id: 9}
			})
			expect(next.a.id).toBe(9)
			expect(next.b.id).toBe(2)
			expect(next.c).toBe(next.b)
		})

		test("a draft moved into a new sibling object, then overwritten at its original key", () => {
			const next = produce({item: {value: 1}, other: {value: 4}}, draft => {
				const other = draft.other
				draft.item.value++
				draft.history = {item: draft.item}
				draft.item = {value: 3}
				other.value++
			})
			expect(next.item.value).toBe(3)
			expect(next.history.item.value).toBe(2)
			expect(next.other.value).toBe(5)
		})

		test("an array element moved by splice, then its old slot overwritten", () => {
			const next = produce([{id: 1}, {id: 2}, {id: 3}], draft => {
				const first = draft[0]
				first.id = 10
				draft.splice(0, 1)
				draft.push(first)
				draft[0] = {id: 0}
			})
			expect(next.map(x => x.id)).toEqual([0, 3, 10])
		})

		test("a getter that reads a second child during the parent copy", () => {
			let d
			let copying = false
			const base = {
				a: {id: 1},
				b: {id: 2},
				get alias() {
					if (d && !copying) {
						copying = true
						return d.b
					}
				}
			}
			const next = produce(base, draft => {
				d = draft
				void draft.a
				draft.b = {id: 77}
			})
			expect(next.b.id).toBe(77)
			expect(next.alias.id).toBe(2)
		})

		test("a getter-captured draft alongside another child draft", () => {
			let captured
			const base = {
				a: {id: 1},
				b: {id: 2},
				get alias() {
					return captured
				}
			}
			const next = produce(base, draft => {
				captured = draft.a
				draft.b.id = 20
				draft.a = {id: 8}
			})
			expect(next.a.id).toBe(8)
			expect(next.b.id).toBe(20)
			expect(next.alias.id).toBe(1)
		})

		test("drafts crossed between keys and then deleted", () => {
			const next = produce({a: {id: 1}, b: {id: 2}}, draft => {
				draft.z = 1
				draft.x = draft.b
				draft.x = draft.a
				draft.a = draft.b
				delete draft.b
			})
			expect(next).toEqual({a: {id: 2}, x: {id: 1}, z: 1})
		})

		test("current() resolves a draft moved to a sibling key", () => {
			let snapshot
			produce({a: {id: 1}, b: null}, draft => {
				draft.a.id = 2
				draft.b = draft.a
				draft.a = null
				snapshot = current(draft)
			})
			expect(isDraft(snapshot.b)).toBe(false)
			expect(snapshot.b.id).toBe(2)
		})
	}
)

describe("finalize updateDraftInParent fast path", () => {
	for (const autoFreeze of [true, false]) {
		test(`overwrites an accessed child draft on an object without leaking drafts (autoFreeze=${autoFreeze})`, () => {
			const {produce: prod} = new Immer({autoFreeze})
			const base = {
				entities: {
					1: {id: 1, name: "a"},
					2: {id: 2, name: "b"}
				}
			}
			const next = prod(base, draft => {
				const existing = draft.entities[1]
				existing.name = "mutated-then-replaced"
				draft.entities[1] = Object.assign({}, existing, {name: "replaced"})
			})
			expect(next.entities[1]).toEqual({id: 1, name: "replaced"})
			expect(isDraft(next.entities[1])).toBe(false)
			expect(next.entities[2]).toBe(base.entities[2])
			expect(Object.isFrozen(next.entities[1])).toBe(autoFreeze)
		})

		test(`finalizes a child draft moved to another key while its original key is overwritten (autoFreeze=${autoFreeze})`, () => {
			const {produce: prod} = new Immer({autoFreeze})
			const base = {a: {x: 1}, b: {x: 2}}
			const next = prod(base, draft => {
				const moved = draft.a
				moved.x = 10
				draft.b = moved
				draft.a = {x: 99}
			})
			expect(next).toEqual({a: {x: 99}, b: {x: 10}})
			expect(isDraft(next.a)).toBe(false)
			expect(isDraft(next.b)).toBe(false)
			expect(Object.isFrozen(next.b)).toBe(autoFreeze)
		})

		test(`finalizes a child draft relocated in a reordered array (autoFreeze=${autoFreeze})`, () => {
			const {produce: prod} = new Immer({autoFreeze})
			const base = {items: [{id: 1}, {id: 2}, {id: 3}]}
			const next = prod(base, draft => {
				const first = draft.items[0]
				first.id = 100
				draft.items.reverse()
			})
			expect(next.items).toEqual([{id: 3}, {id: 2}, {id: 100}])
			expect(isDraft(next.items[2])).toBe(false)
			expect(Object.isFrozen(next.items[2])).toBe(autoFreeze)
		})

		test(`overwrites an accessed child draft in a Map without leaking drafts (autoFreeze=${autoFreeze})`, () => {
			const {produce: prod} = new Immer({autoFreeze})
			const base = new Map([
				["k1", {v: 1}],
				["k2", {v: 2}]
			])
			const next = prod(base, draft => {
				const d1 = draft.get("k1")
				d1.v = 10
				draft.set("k1", {v: 99})
			})
			expect(next.get("k1")).toEqual({v: 99})
			expect(isDraft(next.get("k1"))).toBe(false)
			expect(next.get("k2")).toBe(base.get("k2"))
		})
	}
})
