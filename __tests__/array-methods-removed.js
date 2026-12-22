import {
	Immer,
	enableArrayMethods,
	enablePatches,
	freeze,
	isDraft
} from "../src/immer"
import {clearPlugin, PluginArrayMethods} from "../src/internal"

enablePatches()

for (const enabled of [false, true]) {
	for (const autoFreeze of [false, true]) {
		describe(`removed array values: plugin=${enabled}, autoFreeze=${autoFreeze}`, () => {
			beforeEach(() => {
				if (enabled) enableArrayMethods()
				else clearPlugin(PluginArrayMethods)
			})
			afterEach(() => clearPlugin(PluginArrayMethods))

			for (const method of ["pop", "shift", "splice"]) {
				test(`${method} returns a draft that can move between arrays`, () => {
					for (const frozen of [false, true]) {
						const immer = new Immer({autoFreeze})
						const base = {todo: [{done: false, details: {count: 0}}], done: []}
						if (frozen) freeze(base, true)
						let patches, inverse
						const next = immer.produce(
							base,
							draft => {
								const item =
									method === "splice"
										? draft.todo.splice(0, 1)[0]
										: draft.todo[method]()
								expect(isDraft(item)).toBe(true)
								draft.done.push(item)
								item.done = true
								item.details.count++
							},
							(p, i) => {
								patches = p
								inverse = i
							}
						)
						expect(base.todo[0]).toEqual({done: false, details: {count: 0}})
						expect(next).toEqual({
							todo: [],
							done: [{done: true, details: {count: 1}}]
						})
						expect(next.done[0]).not.toBe(base.todo[0])
						expect(next.done[0].details).not.toBe(base.todo[0].details)
						expect(immer.applyPatches(base, patches)).toEqual(next)
						expect(immer.applyPatches(next, inverse)).toEqual(base)
					}
				})
			}

			test("reuses a child draft that was read before removal", () => {
				const immer = new Immer({autoFreeze})
				const base = {items: [{done: false}], done: []}
				const next = immer.produce(base, draft => {
					const before = draft.items[0]
					const removed = draft.items.pop()
					expect(removed).toBe(before)
					draft.done.push(removed)
					removed.done = true
				})
				expect(base.items[0].done).toBe(false)
				expect(next.done[0].done).toBe(true)
			})

			test("preserves empty no-op return values and structural sharing", () => {
				const immer = new Immer({autoFreeze})
				const base = {items: []}
				const next = immer.produce(base, draft => {
					expect(draft.items.pop()).toBeUndefined()
					expect(draft.items.shift()).toBeUndefined()
					expect(draft.items.splice(0, 0)).toEqual([])
				})
				expect(next).toBe(base)
			})

			test("keeps newly inserted objects undrafted when removed", () => {
				const immer = new Immer({autoFreeze})
				for (const method of ["pop", "shift", "splice"]) {
					const external = {done: false}
					immer.produce({items: []}, draft => {
						draft.items.push(external)
						const item =
							method === "splice"
								? draft.items.splice(0, 1)[0]
								: draft.items[method]()
						expect(item).toBe(external)
						expect(isDraft(item)).toBe(false)
					})
				}
			})
		})
	}
}

test("splice does not read unrelated elements when the plugin is enabled", () => {
	enableArrayMethods()
	let reads = 0
	const unrelated = new Proxy(Object.freeze({}), {
		get(target, key) {
			reads++
			return Reflect.get(target, key)
		}
	})
	const {produce} = new Immer({autoFreeze: false})
	const base = [unrelated, {id: 1}, unrelated, unrelated]
	const next = produce(base, draft => {
		const [removed] = draft.splice(1, 1)
		removed.id = 2
		draft.push(removed)
	})
	clearPlugin(PluginArrayMethods)

	expect(reads).toBe(0)
	expect(base[1].id).toBe(1)
	expect(next).toHaveLength(4)
	expect(next[3]).toEqual({id: 2})
})
