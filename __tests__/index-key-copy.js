import {produce, current, setAutoFreeze} from "../src/immer"

function makeTable() {
	const table = {}
	for (let i = 1; i <= 50; i++) table[i] = {id: i, done: false}
	return table
}

describe("copying objects with integer keys", () => {
	afterEach(() => setAutoFreeze(true))

	test("keeps an own __proto__ key when an integer key is written", () => {
		const base = JSON.parse(
			'{"1": {"a": 1}, "2": 2, "__proto__": {"polluted": true}}'
		)
		const next = produce(base, d => {
			d[2] = 3
		})
		expect(Object.getPrototypeOf(next)).toBe(Object.prototype)
		expect(Object.prototype.hasOwnProperty.call(next, "__proto__")).toBe(true)
		expect(next.polluted).toBe(undefined)
		expect(next[2]).toBe(3)
	})

	test("keeps an own __proto__ key when a nested integer-keyed child changes", () => {
		const base = JSON.parse('{"1": {"a": 1}, "__proto__": {"polluted": true}}')
		const next = produce(base, d => {
			d[1].a = 2
		})
		expect(Object.getPrototypeOf(next)).toBe(Object.prototype)
		expect(next.polluted).toBe(undefined)
		expect(next[1].a).toBe(2)
	})

	test("current() keeps an own __proto__ key on integer-keyed objects", () => {
		const base = JSON.parse('{"1": {"a": 1}, "__proto__": {"polluted": true}}')
		produce(base, d => {
			d[1].a = 2
			const snapshot = current(d)
			expect(Object.getPrototypeOf(snapshot)).toBe(Object.prototype)
			expect(snapshot.polluted).toBe(undefined)
			expect(snapshot[1]).toEqual({a: 2})
		})
	})

	for (const autoFreeze of [true, false]) {
		test(`updates, adds and removes entries (autoFreeze ${autoFreeze})`, () => {
			setAutoFreeze(autoFreeze)
			const base = {ids: [1, 2, 3], entities: makeTable()}
			const next = produce(base, d => {
				d.entities[7].done = true
				d.entities[100] = {id: 100, done: false}
				delete d.entities[3]
			})
			expect(next.entities[7]).toEqual({id: 7, done: true})
			expect(next.entities[100]).toEqual({id: 100, done: false})
			expect(3 in next.entities).toBe(false)
			expect(Object.keys(next.entities)).toHaveLength(50)
			expect(base.entities[7].done).toBe(false)
			expect(3 in base.entities).toBe(true)
			expect(next.entities[8]).toBe(base.entities[8])
			expect(Object.isFrozen(next.entities)).toBe(autoFreeze)
		})

		test(`current() returns plain values for integer-keyed drafts (autoFreeze ${autoFreeze})`, () => {
			setAutoFreeze(autoFreeze)
			const base = {entities: makeTable()}
			produce(base, d => {
				d.entities[4].done = true
				d.entities[60] = {id: 60, done: true}
				const snapshot = current(d.entities)
				expect(snapshot[4]).toEqual({id: 4, done: true})
				expect(snapshot[5]).toBe(base.entities[5])
				expect(snapshot[60]).toEqual({id: 60, done: true})
				expect(Object.keys(snapshot)).toHaveLength(51)
				d.entities[4].done = false
				expect(snapshot[4].done).toBe(true)
			})
		})
	}
})
