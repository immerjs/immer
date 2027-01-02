import {
	die,
	Draft,
	isDraft,
	shallowCopy,
	each,
	DRAFT_STATE,
	set,
	get,
	ImmerState,
	isDraftable,
	isFrozen,
	isPlainObject,
	isSet,
	ArchType,
	isIndexKey
} from "../internal"

/** Takes a snapshot of the current state of a draft and finalizes it (but without freezing). This is a great utility to print the current state during debugging (no Proxies in the way). The output of current can also be safely leaked outside the producer. */
export function current<T>(value: Draft<T>): T
export function current(value: Draft<any>): any {
	if (!isDraft(value)) die(10, value)
	return currentImpl(value)
}

function currentImpl(value: any): any {
	if (!isDraftable(value) || isFrozen(value)) return value
	const state: ImmerState | undefined = value[DRAFT_STATE]
	// A nested producer can draft another draft. Neither that base nor its
	// children are safe to share once the outer producer finishes.
	const baseIsDraft = state && isDraft(state.base_)
	let copy: any
	let strict = true // Default to strict for compatibility
	let keys: PropertyKey[] | undefined
	if (state) {
		if (!state.modified_)
			return baseIsDraft ? currentImpl(state.base_) : state.base_
		strict = state.scope_.immer_.shouldUseStrictIteration()
		// Copy the draft's own copy rather than the proxy, so no traps run per key
		const {copy_} = state
		if (state.type_ === ArchType.Object) {
			const {useStrictShallowCopy_} = state.scope_.immer_
			const copyStrict =
				useStrictShallowCopy_ === true ||
				(useStrictShallowCopy_ === "class_only" && !isPlainObject(copy_))
			keys = strict || copyStrict ? Reflect.ownKeys(copy_) : Object.keys(copy_)
			copy = shallowCopy(copy_, useStrictShallowCopy_, isIndexKey(keys[0]))
			if (!strict && !copyStrict) {
				// Loose copies still include own enumerable symbol keys.
				const symbols = Object.getOwnPropertySymbols(copy)
				for (let i = 0; i < symbols.length; i++) keys.push(symbols[i])
			}
		} else {
			copy = shallowCopy(
				state.type_ === ArchType.Set ? value : copy_,
				state.scope_.immer_.useStrictShallowCopy_
			)
		}
	} else {
		copy = shallowCopy(value, true)
	}
	// Rebuild Sets so snapshots replace their draft values in insertion order.
	const source = copy
	const setCopy = isSet(copy)
	if (setCopy) copy = new Set()
	const base = state && !setCopy && !baseIsDraft ? state.base_ : undefined
	const visit = (key: any, childValue: any) => {
		if (base !== undefined && childValue === get(base, key, state!.type_))
			return
		const childCopy = currentImpl(childValue)
		if (setCopy || childCopy !== childValue) set(copy, key, childCopy)
	}
	if (keys) {
		for (let i = 0; i < keys.length; i++) visit(keys[i], source[keys[i]])
	} else {
		each(source, visit, strict)
	}
	return copy
}
