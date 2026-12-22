"use strict"
import {
	produce,
	setAutoFreeze,
	setUseStrictShallowCopy,
	freeze,
	enableArrayMethods
} from "../src/immer"

runTests("without array methods")
describe("with array methods", () => {
	beforeAll(() => {
		enableArrayMethods()
	})
	runTests("with array methods")
})

function runTests(name) {
	describe("copying frozen arrays - " + name, () => {
		beforeAll(() => {
			setAutoFreeze(true)
		})

		it("turns holes into undefined when copying a frozen holey array", () => {
			// eslint-disable-next-line no-sparse-arrays
			const base = freeze({list: [1, , 3]}, true)
			const next = produce(base, draft => {
				draft.list.push(4)
			})
			expect(next.list).toEqual([1, undefined, 3, 4])
			expect(1 in next.list).toBe(true)
		})

		it("keeps holes in a frozen holey array with strict shallow copy", () => {
			setUseStrictShallowCopy(true)
			try {
				// eslint-disable-next-line no-sparse-arrays
				const base = freeze({list: [1, , 3]}, true)
				const next = produce(base, draft => {
					draft.list.push(4)
				})
				expect(next.list.length).toBe(4)
				expect(1 in next.list).toBe(false)
				expect(next.list[3]).toBe(4)
			} finally {
				setUseStrictShallowCopy(false)
			}
		})

		it("keeps holes when copying an unfrozen holey array", () => {
			// eslint-disable-next-line no-sparse-arrays
			const base = {list: [1, , 3]}
			const next = produce(base, draft => {
				draft.list.push(4)
			})
			expect(next.list.length).toBe(4)
			expect(1 in next.list).toBe(false)
		})

		it("keeps explicit undefined when copying a frozen array", () => {
			const base = freeze({list: [1, undefined, 3]}, true)
			const next = produce(base, draft => {
				draft.list.push(4)
			})
			expect(1 in next.list).toBe(true)
			expect(next.list).toEqual([1, undefined, 3, 4])
		})

		it("keeps the subclass when copying a frozen array subclass", () => {
			class MyArray extends Array {}
			const list = MyArray.from([{a: 1}, {a: 2}])
			const base = freeze({list}, true)
			const next = produce(base, draft => {
				draft.list[0].a = 10
			})
			expect(next.list).toBeInstanceOf(MyArray)
			expect(next.list[0].a).toBe(10)
			expect(next.list[1]).toBe(base.list[1])
		})

		it("does not call a custom iterator when copying a frozen array", () => {
			const iterator = vi.fn(function* () {
				yield "wrong"
			})
			const list = [{a: 1}, {a: 2}]
			Object.defineProperty(list, Symbol.iterator, {value: iterator})
			const base = freeze({list}, true)
			const next = produce(base, draft => {
				draft.list[0].a = 10
			})
			expect(iterator).not.toHaveBeenCalled()
			expect(next.list.length).toBe(2)
			expect(next.list[0].a).toBe(10)
			expect(next.list[1]).toBe(base.list[1])
		})

		it("copies a frozen array correctly across chained updates", () => {
			let state = freeze({list: [{id: 0}, {id: 1}, {id: 2}]}, true)
			for (let i = 0; i < 5; i++) {
				state = produce(state, draft => {
					draft.list.push({id: draft.list.length})
					draft.list[0].id += 10
				})
			}
			expect(state.list.map(x => x.id)).toEqual([50, 1, 2, 3, 4, 5, 6, 7])
			expect(Object.isFrozen(state.list)).toBe(true)
			expect(Object.isFrozen(state.list[7])).toBe(true)
		})
	})
}
