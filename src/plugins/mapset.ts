// types only!
import {
	ImmerState,
	AnyMap,
	AnySet,
	MapState,
	SetState,
	DRAFT_STATE,
	getCurrentScope,
	latest,
	isDraftable,
	createProxy,
	loadPlugin,
	markChanged,
	die,
	ArchType,
	each,
	getValue,
	getProxyDraft,
	isSet,
	is,
	PluginMapSet,
	handleCrossReference
} from "../internal"

// Feature-detect `Iterator.from` (added in ES2025) without augmenting the
// global scope. Declaring `var Iterator` in a `declare global` block leaks a
// conflicting global variable into the bundled `.d.ts` (TS2403 when compiled
// against the ESNext lib). We cast via `globalThis` to satisfy the type checker
// while keeping the runtime feature detect accurate. (#1273)
const _globalIterator = (globalThis as any).Iterator as
	| undefined
	| { from: <T>(iterable: Iterator<T>) => IterableIterator<T> }
const hasIteratorFrom =
	typeof _globalIterator?.from === "function"

export function enableMapSet() {
	class DraftMap extends Map {
		[DRAFT_STATE]: MapState

		constructor(target: AnyMap, parent?: ImmerState) {
			super()
			this[DRAFT_STATE] = {
				type_: ArchType.Map,
				parent_: parent,
				scope_: parent ? parent.scope_ : getCurrentScope()!,
				modified_: false,
				finalized_: false,
				copy_: undefined,
				assigned_: undefined,
				base_: target,
				draft_: this as any,
				isManual_: false,
				revoked_: false,
				callbacks_: []
			}
		}

		get size(): number {
			const state: MapState = this[DRAFT_STATE]
			assertUnrevoked(state)
			return latest(state).size
		}

		has(key: any): boolean {
			const state: MapState = this[DRAFT_STATE]
			assertUnrevoked(state)
			return latest(state).has(key)
		}

		set(key: any, value: any) {
			const state: MapState = this[DRAFT_STATE]
			assertUnrevoked(state)
			if (!latest(state).has(key) || !is(latest(state).get(key), value)) {
				prepareMapCopy(state)
				markChanged(state)
				state.assigned_!.set(key, true)
				state.copy_!.set(key, value)
				state.assigned_!.set(key, true)
				handleCrossReference(state, key, value)
			}
			return this
		}

		delete(key: any): boolean {
			if (!this.has(key)) {
				return false
			}

			const state: MapState = this[DRAFT_STATE]
			assertUnrevoked(state)
			prepareMapCopy(state)
			markChanged(state)
			if (state.base_.has(key)) {
				state.assigned_!.set(key, false)
			} else {
				state.assigned_!.delete(key)
			}
			state.copy_!.delete(key)
			return true
		}

		clear() {
			const state: MapState = this[DRAFT_STATE]
			assertUnrevoked(state)
			if (latest(state).size) {
				prepareMapCopy(state)
				markChanged(state)
				state.assigned_ = new Map()
				each(state.base_, key => {
					state.assigned_!.set(key, false)
				})
				state.copy_!.clear()
			}
		}

		forEach(cb: (value: any, key: any, self: any) => void, thisArg?: any) {
			const state: MapState = this[DRAFT_STATE]
			assertUnrevoked(state)
			prepareMapCopy(state)
			latest(state).forEach((_value: any, key: any, _map: any) => {
				cb.call(thisArg, this.get(key), key, this)
			})
		}

		get(key: any): any {
			const state: MapState = this[DRAFT_STATE]
			assertUnrevoked(state)
			const value = latest(state).get(key)
			if (state.finalized_ || !isDraftable(value)) {
				return value
			}
			if (value !== state.base_.get(key)) {
				return value // either already drafted or reassigned
			}
			// despite what it looks, this creates a draft only once, see above condition
			const draft = createProxy(state.scope_, value, state, key)
			prepareMapCopy(state)
			state.copy_!.set(key, draft)
			return draft
		}

		getOrInsert(key: any, value: any): any {
			if (this.has(key)) {
				return this.get(key)
			}
			this.set(key, value)
			return value
		}

		getOrInsertComputed(key: any, callback: (key: any) => any): any {
			assertUnrevoked(this[DRAFT_STATE])
			if (typeof callback !== "function") {
				throw new TypeError("getOrInsertComputed callback is not a function")
			}
			if (this.has(key)) {
				return this.get(key)
			}
			const canonicalKey = Object.is(key, -0) ? 0 : key
			const value = callback(canonicalKey)
			this.set(canonicalKey, value)
			return value
		}

		keys(): IterableIterator<any> {
			const state: MapState = this[DRAFT_STATE]
			assertUnrevoked(state)
			prepareMapCopy(state)
			return latest(state).keys()
		}

		values(): IterableIterator<any> {
			const iterator = this.keys()
			return iteratorFrom({
				next: () => {
					const r = iterator.next()
					/* istanbul ignore next */
					if (r.done) return r
					const value = this.get(r.value)
					return {
						done: false,
						value
					}
				}
			})
		}

		entries(): IterableIterator<[any, any]> {
			const iterator = this.keys()
			return iteratorFrom({
				next: () => {
					const r = iterator.next()
					/* istanbul ignore next */
					if (r.done) return r
					const value = this.get(r.value)
					return {
						done: false,
						value: [r.value, value]
					}
				}
			})
		}

		[Symbol.iterator]() {
			return this.entries()
		}
	}

	function iteratorFrom<T, TReturn>(
		iterable: Iterator<T, TReturn>
	): IterableIterator<T> {
		if (hasIteratorFrom) {
			return _globalIterator!.from(iterable)
		}

		const iterator: IterableIterator<T> = {
			...iterable,
			[Symbol.iterator]: () => iterator
		}

		return iterator
	}

	function proxyMap_<T extends AnyMap>(
		target: T,
		parent?: ImmerState
	): [T, MapState] {
		// @ts-ignore
		const map = new DraftMap(target, parent)
		return [map as any, map[DRAFT_STATE]]
	}

	function prepareMapCopy(state: MapState) {
		if (!state.copy_) {
			state.assigned_ = new Map()
			state.copy_ = new Map(state.base_)
		}
	}

	class DraftSet extends Set {
		[DRAFT_STATE]: SetState
		constructor(target: AnySet, parent?: ImmerState) {
			super()
			this[DRAFT_STATE] = {
				type_: ArchType.Set,
				parent_: parent,
				scope_: parent ? parent.scope_ : getCurrentScope()!,
				modified_: false,
				finalized_: false,
				copy_: undefined,
				base_: target,
				draft_: this,
				drafts_: new Map(),
				revoked_: false,
				isManual_: false,
				assigned_: undefined,
				callbacks_: []
			}
		}

		get size(): number {
			const state: SetState = this[DRAFT_STATE]
			assertUnrevoked(state)
			return latest(state).size
		}

		has(value: any): boolean {
			const state: SetState = this[DRAFT_STATE]
			assertUnrevoked(state)
			// bit of trickery here, to be able to recognize both the value, and the draft of its value
			if (!state.copy_) {
				return state.base_.has(value)
			}
			return state.copy_.has(value) || findSetDraft(state, value) !== undefined
		}

		add(value: any): any {
			const state: SetState = this[DRAFT_STATE]
			assertUnrevoked(state)
			if (!this.has(value)) {
				prepareSetCopy(state)
				markChanged(state)
				if (state.base_.has(value)) {
					// A removed draft may have edits that adding the original discards.
					addSetBaseEntry(state, value)
				} else {
					const entry = state.drafts_.size ? getProxyDraft(value) : null
					if (
						entry?.parent_ === state &&
						state.drafts_.get(entry.base_) !== value
					) {
						// Prefer the fresh draft for original lookups while it is
						// present. A saved draft can be restored before it is removed.
						const restored = (state.restoredDrafts_ ??= new Map())
						if (!restored.has(entry.base_)) restored.set(entry.base_, new Set())
						restored.get(entry.base_)!.add(value)
					}
					state.copy_!.add(value)
					handleCrossReference(state, value, value)
				}
			}
			return this
		}

		delete(value: any): any {
			if (!this.has(value)) {
				return false
			}

			const state: SetState = this[DRAFT_STATE]
			assertUnrevoked(state)
			prepareSetCopy(state)
			markChanged(state)
			if (state.copy_!.delete(value)) return true
			const draft = findSetDraft(state, value)
			return draft !== undefined && state.copy_!.delete(draft)
		}

		clear() {
			const state: SetState = this[DRAFT_STATE]
			assertUnrevoked(state)
			if (latest(state).size) {
				// Keep an existing copy for live iterators, but don't draft entries
				// just to discard them when clear() is the first operation.
				if (state.copy_) state.copy_.clear()
				else state.copy_ = new Set()
				markChanged(state)
			}
		}

		values(): IterableIterator<any> {
			const state: SetState = this[DRAFT_STATE]
			assertUnrevoked(state)
			prepareSetCopy(state)
			return state.copy_!.values()
		}

		entries(): IterableIterator<[any, any]> {
			const state: SetState = this[DRAFT_STATE]
			assertUnrevoked(state)
			prepareSetCopy(state)
			return state.copy_!.entries()
		}

		keys(): IterableIterator<any> {
			return this.values()
		}

		[Symbol.iterator]() {
			return this.values()
		}

		forEach(cb: any, thisArg?: any) {
			const iterator = this.values()
			let result = iterator.next()
			while (!result.done) {
				cb.call(thisArg, result.value, result.value, this)
				result = iterator.next()
			}
		}
	}

	// The native composition methods can't see the values of a DraftSet. Run them on
	// plain Sets of original objects, so that an object matches its own draft, and
	// swap the drafts back in afterwards.
	for (const name of [
		"union",
		"intersection",
		"difference",
		"symmetricDifference",
		"isSubsetOf",
		"isSupersetOf",
		"isDisjointFrom"
	]) {
		const method = (Set.prototype as any)[name]
		if (method)
			(DraftSet.prototype as any)[name] = function (other: any) {
				const values = new Map()
				const toOriginals = (source: any) =>
					new Set(
						Array.from(source.keys(), value => {
							let original: any = value
							let state
							// In a nested producer, the base of a draft can be a draft too
							while ((state = getProxyDraft(original))) original = state.base_
							values.set(original, value)
							return original
						})
					)
				// Leave invalid arguments to the native method, which throws
				if (other.size >= 0) other = toOriginals(other)
				const result = method.call(toOriginals(this), other)
				return isSet(result)
					? new Set(Array.from(result, value => values.get(value)))
					: result
			}
	}

	function proxySet_<T extends AnySet>(
		target: T,
		parent?: ImmerState
	): [T, SetState] {
		// @ts-ignore
		const set = new DraftSet(target, parent)
		return [set as any, set[DRAFT_STATE]]
	}

	function findSetDraft(state: SetState, value: any) {
		const draft = state.drafts_.get(value)
		if (draft === undefined || state.copy_!.has(draft)) return draft
		const restored = state.restoredDrafts_?.get(value)
		if (restored) {
			for (const entry of restored) {
				if (state.copy_!.has(entry)) return entry
				// Re-adding this draft registers it again. Avoid rescanning removed drafts.
				restored.delete(entry)
			}
		}
	}

	function addSetBaseEntry(state: SetState, value: any) {
		if (isDraftable(value)) {
			// Use the insertion index as the key. Treating the member itself as a
			// property key during finalization can coerce it to a string.
			const draft = createProxy(state.scope_, value, state, state.copy_!.size)
			state.drafts_.set(value, draft)
			state.copy_!.add(draft)
		} else {
			state.copy_!.add(value)
		}
	}

	function prepareSetCopy(state: SetState) {
		if (!state.copy_) {
			// create drafts for all entries to preserve insertion order
			state.copy_ = new Set()
			state.base_.forEach(value => addSetBaseEntry(state, value))
		}
	}

	function assertUnrevoked(state: any /*ES5State | MapState | SetState*/) {
		if (state.revoked_) die(3, JSON.stringify(latest(state)))
	}

	function fixSetContents(target: ImmerState) {
		// For sets we clone before iterating, otherwise we can get in endless loop due to modifying during iteration, see #628
		// To preserve insertion order in all cases we then clear the set
		if (target.type_ === ArchType.Set && target.copy_) {
			const copy = new Set(target.copy_)
			target.copy_.clear()
			copy.forEach(value => {
				target.copy_!.add(getValue(value))
			})
		}
	}

	loadPlugin(PluginMapSet, {proxyMap_, proxySet_, fixSetContents})
}
