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
	if (state && !state.modified_) return state.base_

	const wasFinalized = state?.finalized_ ?? false
	if (state) {
		// Optimization: avoid generating new drafts during copying
		state.finalized_ = true
	}
	try {
		const source = shallowCopy(
			value,
			state?.scope_.immer_.useStrictShallowCopy_ ?? true
		)
		// Rebuild Sets so snapshots replace their draft values in insertion order.
		const setCopy = isSet(source)
		const copy = setCopy ? new Set() : source
		// Children a draft still shares with its base hold no drafts, so they are reused as is
		const base = setCopy ? undefined : state?.base_
		each(
			source,
			(key, childValue) => {
				if (base !== undefined && childValue === get(base, key, state!.type_))
					return
				set(copy, key, currentImpl(childValue))
			},
			state?.scope_.immer_.shouldUseStrictIteration() ?? true
		)
		return copy
	} finally {
		if (state) state.finalized_ = wasFinalized
	}
}
