import {Immer, enableArrayMethods, isDraft} from "../src/immer"
import {clearPlugin, PluginArrayMethods} from "../src/internal"

for (const enabled of [false, true]) {
	for (const autoFreeze of [false, true]) {
		describe(`find: plugin=${enabled}, autoFreeze=${autoFreeze}`, () => {
			beforeEach(() => {
				if (enabled) enableArrayMethods()
				else clearPlugin(PluginArrayMethods)
			})
			afterEach(() => clearPlugin(PluginArrayMethods))

			const base = () => ({
				items: [
					{id: 1, type: "A"},
					{id: 2, type: "B"},
					{id: 3, type: "A"}
				]
			})

			test("passes value, index, array and thisArg to the predicate", () => {
				const {produce} = new Immer({autoFreeze})
				const calls = []
				const context = {wanted: 2}
				produce(base(), draft => {
					const found = draft.items.find(function (item, index, array) {
						calls.push([item.id, index, array.length, this])
						return item.id === this.wanted
					}, context)
					expect(found.id).toBe(2)
				})
				expect(calls).toEqual([
					[1, 0, 3, context],
					[2, 1, 3, context]
				])
			})

			test("findLast scans from the end and passes thisArg", () => {
				const {produce} = new Immer({autoFreeze})
				const indices = []
				const context = {type: "A"}
				produce(base(), draft => {
					const found = draft.items.findLast(function (item, index) {
						indices.push(index)
						return item.type === this.type
					}, context)
					expect(found.id).toBe(3)
				})
				expect(indices).toEqual([2])
			})

			test("returns undefined when nothing matches", () => {
				const {produce} = new Immer({autoFreeze})
				produce(base(), draft => {
					expect(draft.items.find(item => item.id === 9)).toBe(undefined)
					expect(draft.items.findLast(item => item.id === 9)).toBe(undefined)
				})
			})

			test("returns the same draft as index access, and writes apply", () => {
				const {produce} = new Immer({autoFreeze})
				const state = base()
				const result = produce(state, draft => {
					const viaIndex = draft.items[1]
					const found = draft.items.find(item => item.id === 2)
					expect(isDraft(found)).toBe(true)
					expect(found).toBe(viaIndex)
					found.type = "C"
					expect(draft.items.findLast(item => item.type === "C")).toBe(found)
				})
				expect(result.items[1]).toEqual({id: 2, type: "C"})
				expect(result.items[0]).toBe(state.items[0])
				expect(Object.isFrozen(result.items[1])).toBe(autoFreeze)
			})
		})
	}
}
