import {Immer, enableMapSet, freeze, isDraft} from "../src/immer"

enableMapSet()

describe.each([false, true])("returned Sets with autoFreeze=%s", autoFreeze => {
	const immer = new Immer({autoFreeze})

	test.each([false, true])("finalizes draft entries, nested=%s", nested => {
		const first = {id: 1}
		const second = {id: 2}
		const base = {first, second}
		const result = immer.produce(base, draft => {
			const items = new Set([
				"before",
				draft.first,
				"middle",
				draft.second,
				"after"
			])
			return nested ? {items} : items
		})
		const items = nested ? result.items : result
		expect([...items]).toEqual(["before", first, "middle", second, "after"])
		expect(items.size).toBe(5)
		expect([...items][1]).toBe(first)
		expect([...items].some(isDraft)).toBe(false)
		expect(base).toEqual({first: {id: 1}, second: {id: 2}})
	})

	test.each([{values: []}, {values: [1, 2, 3]}])(
		"keeps non-draft contents $values",
		({values}) => {
			const result = immer.produce({}, () => new Set(values))
			expect([...result]).toEqual(values)
		}
	)
})

describe.each([false, true])(
	"nested Set producer, autoFreeze=%s",
	autoFreeze => {
		const immer = new Immer({autoFreeze})

		test.each([false, true])(
			"updates members after merging the inner result, frozen=%s",
			frozen => {
				const makeBase = () => ({
					items: new Set([
						{id: 1, done: false},
						{id: 2, done: false}
					])
				})
				const base = frozen ? freeze(makeBase(), true) : makeBase()
				const expectedBase = makeBase()

				const result = immer.produce(base, draft => {
					draft.items = immer.produce(draft.items, items => {
						for (const item of items) {
							if (item.id === 1) item.done = true
						}
					})
					for (const item of draft.items) {
						if (item.id === 2) item.done = true
					}
				})

				expect([...result.items]).toEqual([
					{id: 1, done: true},
					{id: 2, done: true}
				])
				expect(result.items.size).toBe(2)
				expect([...result.items].some(isDraft)).toBe(false)
				expect(base).toEqual(expectedBase)
			}
		)
	}
)
