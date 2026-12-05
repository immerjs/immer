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
	isSet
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
	let copy: any
	let strict = true // Default to strict for compatibility
	if (state) {
		if (!state.modified_)
			return isDraft(state.base_) ? currentImpl(state.base_) : state.base_
		// Optimization: avoid generating new drafts during copying
		state.finalized_ = true
		copy = shallowCopy(value, state.scope_.immer_.useStrictShallowCopy_)
		strict = state.scope_.immer_.shouldUseStrictIteration()
	} else {
		copy = shallowCopy(value, true)
	}
	// Rebuild Sets so snapshots replace their draft values in insertion order.
	const source = copy
	const setCopy = isSet(copy)
	if (setCopy) copy = new Set()
	// Children a draft still shares with its base hold no drafts, so they are reused as is.
	// The base of a nested producer, or a base that is itself a draft, can hold drafts.
	const base =
		state && !setCopy && !state.scope_.parent_ && !isDraft(state.base_)
			? state.base_
			: undefined
	each(
		source,
		(key, childValue) => {
			if (base !== undefined && childValue === get(base, key, state!.type_))
				return
			set(copy, key, currentImpl(childValue))
		},
		strict
	)
	if (state) {
		state.finalized_ = false
	}
	return copy
}
