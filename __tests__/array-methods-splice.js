import {
	Immer,
	enableArrayMethods,
	enablePatches,
	freeze,
	isDraft
} from "../src/immer"
import {clearPlugin, PluginArrayMethods} from "../src/internal"

enablePatches()

function nativeResult(base, args) {
	const copy = base.slice()
	const removed = copy.splice(...args)
	return {copy, removed}
}

// Removed base elements come back as drafts, which vitest's toEqual cannot
// compare against plain objects; snapshot them through JSON instead.
function toPlain(value) {
	return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

// Splice shapes that exercise the argument normalization of
// Array.prototype.splice: clamping, negative start, NaN/Infinity, fractions,
// one-argument and no-argument forms.
const spliceCases = [
	{title: "no arguments", base: [1, 2, 3], args: []},
	{title: "no-op deleteCount 0", base: [1, 2, 3], args: [1, 0]},
	{title: "one argument removes the tail", base: [1, 2, 3], args: [1]},
	{title: "negative start", base: [1, 2, 3], args: [-1, 1]},
	{
		title: "negative start past the beginning",
		base: [1, 2, 3],
		args: [-100, 2]
	},
	{title: "start past the end", base: [1, 2, 3], args: [100, 5]},
	{title: "NaN start", base: [1, 2, 3], args: [NaN, 1]},
	{
		title: "fractional start and deleteCount",
		base: [1, 2, 3, 4],
		args: [1.7, 1.2]
	},
	{
		title: "Infinity start inserts at the end",
		base: [1, 2, 3],
		args: [Infinity, 1, 9]
	},
	{title: "negative Infinity start", base: [1, 2, 3], args: [-Infinity, 1]},
	{title: "remove first", base: [{a: 1}, {a: 2}, {a: 3}], args: [0, 1]},
	{
		title: "insert in the middle",
		base: [{a: 1}, {a: 2}],
		args: [1, 0, {b: 1}, {b: 2}]
	},
	{
		title: "replace a range",
		base: [{a: 1}, {a: 2}, {a: 3}, {a: 4}],
		args: [1, 2, {c: 1}]
	},
	{
		title: "delete count larger than the rest",
		base: [{a: 1}, {a: 2}],
		args: [1, 5, "x"]
	},
	{title: "delete everything", base: [1, 2, 3], args: [0, 100]}
]

for (const enabled of [false, true]) {
	for (const autoFreeze of [false, true]) {
		describe(`splice: plugin=${enabled}, autoFreeze=${autoFreeze}`, () => {
			beforeEach(() => {
				if (enabled) enableArrayMethods()
				else clearPlugin(PluginArrayMethods)
			})
			afterEach(() => clearPlugin(PluginArrayMethods))

			for (const c of spliceCases) {
				test(`${c.title} matches Array.prototype.splice`, () => {
					const immer = new Immer({autoFreeze})
					const base = c.base
					const expected = nativeResult(base, c.args)
					let removed
					const next = immer.produce({items: base}, draft => {
						removed = toPlain(draft.items.splice(...c.args))
					})
					expect(next.items).toEqual(expected.copy)
					expect(removed).toEqual(toPlain(expected.removed))
					expect(base).toEqual(c.base)
				})
			}

			test("no-op splice preserves structural sharing", () => {
				const immer = new Immer({autoFreeze})
				const base = {items: [1, 2, 3]}
				const next = immer.produce(base, draft => {
					expect(draft.items.splice()).toEqual([])
					expect(draft.items.splice(1, 0)).toEqual([])
					expect(draft.items.splice(0, 0)).toEqual([])
				})
				expect(next).toBe(base)
			})

			test("replacing a value with an equal one preserves structural sharing", () => {
				const immer = new Immer({autoFreeze})
				const base = {items: [1, 2, 3], untouched: {a: 1}}
				const next = immer.produce(base, draft => {
					expect(draft.items.splice(1, 1, 2)).toEqual([2])
					expect(draft.items.splice(-1, 1, 3)).toEqual([3])
				})
				expect(next).toBe(base)
				expect(next.items).toBe(base.items)
				expect(next.untouched).toBe(base.untouched)
			})

			test("replacing NaN with NaN is a no-op", () => {
				const immer = new Immer({autoFreeze})
				const base = {items: [1, NaN, 3]}
				const next = immer.produce(base, draft => {
					expect(draft.items.splice(1, 1, NaN).length).toBe(1)
				})
				expect(next).toBe(base)
			})

			test("replacing an object with itself keeps references", () => {
				const immer = new Immer({autoFreeze})
				const base = {items: [{a: 1}, {a: 2}]}
				const replacement = base.items[1]
				const next = immer.produce(base, draft => {
					const removed = draft.items.splice(1, 1, replacement)
					expect(isDraft(removed[0])).toBe(true)
					expect(toPlain(removed)).toEqual([{a: 2}])
				})
				expect(next).toBe(base)
				expect(next.items).toBe(base.items)
			})

			test("replacing an element with its own draft keeps references", () => {
				const immer = new Immer({autoFreeze})
				const base = {items: [{a: 1}, {a: 2}]}
				const next = immer.produce(base, draft => {
					const item = draft.items[1]
					const removed = draft.items.splice(1, 1, item)
					expect(removed[0]).toBe(item)
				})
				expect(next).toBe(base)
				expect(next.items).toBe(base.items)
			})

			test("replacement with one different value is a change", () => {
				const immer = new Immer({autoFreeze})
				const base = {items: [1, 2, 3]}
				const next = immer.produce(base, draft => {
					draft.items.splice(0, 2, 1, 9)
				})
				expect(next).toEqual({items: [1, 9, 3]})
				expect(base).toEqual({items: [1, 2, 3]})
			})

			test("equal replacement after an earlier change adds no patches", () => {
				const immer = new Immer({autoFreeze})
				const base = {items: [1, 2, 3]}
				const [next, patches, inverse] = immer.produceWithPatches(
					base,
					draft => {
						draft.items[0] = 9
						draft.items.splice(1, 1, 2)
					}
				)
				expect(next).toEqual({items: [9, 2, 3]})
				expect(patches).toEqual([{op: "replace", path: ["items", 0], value: 9}])
				expect(inverse).toEqual([{op: "replace", path: ["items", 0], value: 1}])
			})

			test("equal replacement produces no patches", () => {
				const immer = new Immer({autoFreeze})
				const base = {items: [1, 2, 3]}
				const [next, patches, inverse] = immer.produceWithPatches(
					base,
					draft => {
						draft.items.splice(1, 1, 2)
					}
				)
				expect(next).toBe(base)
				expect(patches).toEqual([])
				expect(inverse).toEqual([])
			})

			test("removed base elements are drafts and propagate mutations", () => {
				const immer = new Immer({autoFreeze})
				const base = {items: [{a: 1}, {a: 2}], done: []}
				const next = immer.produce(base, draft => {
					const removed = draft.items.splice(0, 1)
					expect(isDraft(removed[0])).toBe(true)
					draft.done.push(removed[0])
					removed[0].a = 7
				})
				expect(next).toEqual({items: [{a: 2}], done: [{a: 7}]})
				expect(base).toEqual({items: [{a: 1}, {a: 2}], done: []})
			})

			test("moved elements read after splice are drafted lazily", () => {
				const immer = new Immer({autoFreeze})
				const base = {items: [{a: 1}, {a: 2}, {a: 3}]}
				const next = immer.produce(base, draft => {
					draft.items.splice(0, 1)
					expect(isDraft(draft.items[0])).toBe(true)
					draft.items[0].a = 22
				})
				expect(next.items).toEqual([{a: 22}, {a: 3}])
				expect(base.items).toEqual([{a: 1}, {a: 2}, {a: 3}])
			})

			test("an element drafted before splice stays attached after shifting", () => {
				const immer = new Immer({autoFreeze})
				const base = {items: [{a: 1}, {a: 2}, {a: 3}]}
				const next = immer.produce(base, draft => {
					const item = draft.items[1]
					draft.items.splice(0, 0, {a: 0})
					item.a = 20
				})
				expect(next.items).toEqual([{a: 0}, {a: 1}, {a: 20}, {a: 3}])
				expect(base.items).toEqual([{a: 1}, {a: 2}, {a: 3}])
			})

			test("inserted values that contain drafts are finalized", () => {
				const immer = new Immer({autoFreeze})
				const base = {items: [{a: 1}, {a: 2}]}
				const next = immer.produce(base, draft => {
					draft.items.splice(1, 0, {copy: draft.items[0]})
				})
				expect(next.items).toEqual([{a: 1}, {copy: {a: 1}}, {a: 2}])
				expect(base).toEqual({items: [{a: 1}, {a: 2}]})
			})

			for (const c of spliceCases) {
				test(`patches round trip: ${c.title}`, () => {
					const immer = new Immer({autoFreeze})
					const base = {items: c.base}
					const [next, patches, inverse] = immer.produceWithPatches(
						base,
						draft => {
							draft.items.splice(...c.args)
						}
					)
					expect(immer.applyPatches(base, patches)).toEqual(next)
					expect(immer.applyPatches(next, inverse)).toEqual(base)
				})
			}

			test("patches round trip for removal, insertion and replacement", () => {
				const immer = new Immer({autoFreeze})
				const base = {items: [{a: 1}, {a: 2}, {a: 3}, {a: 4}]}
				const [next, patches, inverse] = immer.produceWithPatches(
					base,
					draft => {
						draft.items.splice(1, 2, {b: 1})
					}
				)
				expect(next.items).toEqual([{a: 1}, {b: 1}, {a: 4}])
				expect(immer.applyPatches(base, patches)).toEqual(next)
				expect(immer.applyPatches(next, inverse)).toEqual(base)
			})

			test("arguments that need coercion keep native semantics", () => {
				const immer = new Immer({autoFreeze})
				const base = {items: [1, 2, 3]}
				const next = immer.produce(base, draft => {
					// String arguments are coerced by the native method
					draft.items.splice("1", "1", 9)
				})
				expect(next).toEqual({items: [1, 9, 3]})
				expect(base).toEqual({items: [1, 2, 3]})
			})

			test("coercion side effects on the draft are preserved", () => {
				const immer = new Immer({autoFreeze})
				const base = {items: [1, 2, 3]}
				const next = immer.produce(base, draft => {
					const start = {
						valueOf() {
							draft.items.push(99)
							return 0
						}
					}
					draft.items.splice(start, 1)
				})
				// Array.prototype.splice captures the length before coercing the
				// arguments, so the pushed value is truncated away.
				expect(next).toEqual({items: [2, 3]})
				expect(base).toEqual({items: [1, 2, 3]})
			})

			test("splice works on frozen input", () => {
				const immer = new Immer({autoFreeze})
				const base = freeze({items: [{a: 1}, {a: 2}]}, true)
				const next = immer.produce(base, draft => {
					draft.items.splice(0, 1, {a: 0})
				})
				expect(next).toEqual({items: [{a: 0}, {a: 2}]})
				expect(base).toEqual({items: [{a: 1}, {a: 2}]})
			})
		})
	}
}
