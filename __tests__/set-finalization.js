import {Immer, enableMapSet, isDraft} from "../src/immer"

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

describe.each([false, true])("Set members with autoFreeze=%s", autoFreeze => {
	const immer = new Immer({autoFreeze})
	const withoutPrototype = value => Object.assign(Object.create(null), value)

	test("updates members without a prototype", () => {
		const base = new Set([withoutPrototype({id: 1}), withoutPrototype({id: 2})])
		const result = immer.produce(base, draft => {
			for (const item of draft) if (item.id === 2) item.done = true
		})
		expect([...result]).toEqual([{id: 1}, {id: 2, done: true}])
		expect([...result][0]).toBe([...base][0])
		expect([...base]).toEqual([{id: 1}, {id: 2}])
	})

	test("adds a draft without a prototype", () => {
		const base = {item: withoutPrototype({id: 1}), items: new Set()}
		const result = immer.produce(base, draft => {
			draft.items.add(draft.item)
		})
		expect([...result.items][0]).toBe(base.item)
	})

	test("does not leave drafts in an array that was moved to the end", () => {
		const first = [{x: 0}, {x: 1}]
		const second = [{x: 2}]
		const result = immer.produce(new Set([first, second]), draft => {
			const [item] = draft
			draft.delete(item)
			draft.add(item)
			item[0].x = 5
		})
		const moved = [...result][1]
		expect([...result][0]).toBe(second)
		expect(moved.some(isDraft)).toBe(false)
		expect(moved).toEqual([{x: 5}, {x: 1}])
		expect(moved[1]).toBe(first[1])
	})
})
