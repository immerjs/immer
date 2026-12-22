import {
	has,
	is,
	isDraftable,
	shallowCopy,
	latest,
	ImmerBaseState,
	ImmerState,
	Drafted,
	AnyObject,
	AnyArray,
	Objectish,
	getCurrentScope,
	getPrototypeOf,
	DRAFT_STATE,
	die,
	createProxy,
	ArchType,
	handleCrossReference,
	WRITABLE,
	CONFIGURABLE,
	ENUMERABLE,
	VALUE,
	isArray,
	isArrayIndex,
	isIndexKey,
	getOptionalPlugin,
	PluginPatches
} from "../internal"

interface ProxyBaseState extends ImmerBaseState {
	parent_?: ImmerState
	revoke_(): void
	// The first child draft read from a draft that has no copy yet. Keeping it
	// here instead of in `copy_` means reading nested data doesn't copy the parent.
	childKey_?: PropertyKey
	childDraft_?: Drafted
	baseIsDraft_: boolean
}

export interface ProxyObjectState extends ProxyBaseState {
	type_: ArchType.Object
	base_: any
	copy_: any
	draft_: Drafted<AnyObject, ProxyObjectState>
}

export interface ProxyArrayState extends ProxyBaseState {
	type_: ArchType.Array
	base_: AnyArray
	copy_: AnyArray | null
	draft_: Drafted<AnyArray, ProxyArrayState>
	operationMethod?: string
	allIndicesReassigned_?: boolean
	baseRefs_?: Set<any>
}

type ProxyState = ProxyObjectState | ProxyArrayState

/**
 * Returns a new draft of the `base` object.
 *
 * The second argument is the parent draft-state (used internally).
 */
export function createProxyProxy<T extends Objectish>(
	base: T,
	parent?: ImmerState
): [Drafted<T, ProxyState>, ProxyState] {
	const baseIsArray = isArray(base)
	const state: ProxyState = {
		type_: baseIsArray ? ArchType.Array : (ArchType.Object as any),
		// Track which produce call this is associated with.
		scope_: parent ? parent.scope_ : getCurrentScope()!,
		// True for both shallow and deep changes.
		modified_: false,
		// Used during finalization.
		finalized_: false,
		// Track which properties have been assigned (true) or deleted (false).
		// actually instantiated in `prepareCopy()`
		assigned_: undefined,
		// The parent draft state.
		parent_: parent,
		// The base state.
		base_: base,
		// The base proxy.
		draft_: null as any, // set below
		// The base copy with any updated values.
		copy_: null,
		// Called by the `produce` function.
		revoke_: null as any,
		isManual_: false,
		// `callbacks` actually gets assigned in `createProxy`
		callbacks_: undefined as any,
		childKey_: undefined,
		childDraft_: undefined,
		baseIsDraft_: !!(base as any)[DRAFT_STATE]
	}

	// the traps must target something, a bit like the 'real' base.
	// but also, we need to be able to determine from the target what the relevant state is
	// (to avoid creating traps per instance to capture the state in closure,
	// and to avoid creating weird hidden properties as well)
	// So the trick is to use 'state' as the actual 'target'! (and make sure we intercept everything)
	// Note that in the case of an array, we put the state in an array to have better Reflect defaults ootb
	let target: T = state as any
	let traps: ProxyHandler<object | Array<any>> = objectTraps
	if (baseIsArray) {
		target = [state] as any
		traps = arrayTraps
	}

	const {revoke, proxy} = Proxy.revocable(target, traps)
	state.draft_ = proxy as any
	state.revoke_ = revoke
	return [proxy as any, state]
}

const hasOwn = Object.prototype.hasOwnProperty

/**
 * Object drafts
 */
export const objectTraps: ProxyHandler<ProxyState> = {
	get(state, prop) {
		if (prop === DRAFT_STATE) return state

		const source = latest(state)
		if (!hasOwn.call(source, prop)) {
			// Intercept array methods so that we can override
			// behavior and skip proxy creation for perf
			if (state.type_ === ArchType.Array && typeof prop === "string") {
				const arrayPlugin = state.scope_.arrayMethodsPlugin_
				if (arrayPlugin?.isArrayOperationMethod(prop)) {
					return arrayPlugin.createMethodInterceptor(state, prop)
				}
			}
			// non-existing or non-own property...
			return readPropFromProto(state, source, prop)
		}
		const value = source[prop]
		if (
			state.finalized_ ||
			value === null ||
			(typeof value !== "object" && typeof value !== "function")
		) {
			return value
		}

		// Check for existing draft in modified state.
		// Assigned values are never drafted. This catches any drafts we created, too.
		if (
			value ===
				(state.baseIsDraft_ ? peek(state.base_, prop) : state.base_[prop]) ||
			isRelocatedBaseRef(state, prop, value)
		) {
			if (!isDraftable(value)) return value
			// During mutating array operations, defer proxy creation for array elements
			// This optimization avoids creating unnecessary proxies during sort/reverse
			if (
				state.type_ === ArchType.Array &&
				(state as ProxyArrayState).operationMethod &&
				typeof prop === "string" &&
				isArrayIndex(prop)
			) {
				// Return raw value during mutating operations, create proxy only if modified
				return value
			}
			// Ensure array keys are always numbers
			const childKey = state.type_ === ArchType.Array ? +(prop as string) : prop
			if (!state.copy_) {
				if (state.childDraft_ === undefined) {
					state.childKey_ = childKey
					return (state.childDraft_ = createProxy(
						state.scope_,
						value,
						state,
						childKey
					))
				}
				if (state.childKey_ === childKey) return state.childDraft_
			}
			prepareCopy(state, prop)
			const childDraft = createProxy(state.scope_, value, state, childKey)

			return (state.copy_![childKey] = childDraft)
		}
		return value
	},
	has(state, prop) {
		return prop in latest(state)
	},
	ownKeys(state) {
		return Reflect.ownKeys(latest(state))
	},
	set(
		state: ProxyObjectState,
		prop: string /* strictly not, but helps TS */,
		value
	) {
		// An own property shadows any setter on the prototype chain
		const source = latest(state)
		const desc = hasOwn.call(source, prop)
			? undefined
			: getDescriptorFromProto(source, prop)
		if (desc?.set) {
			// special case: if this write is captured by a setter, we have
			// to trigger it with the correct context
			desc.set.call(state.draft_, value)
			return true
		}
		if (!state.modified_) {
			// the last check is because we need to be able to distinguish setting a non-existing to undefined (which is a change)
			// from setting an existing property with value undefined to undefined (which is not a change)
			const current = cachedChild(state, prop) ?? peek(latest(state), prop)
			// special case, if we assigning the original value to a draft, we can ignore the assignment
			const currentState: ProxyObjectState = current?.[DRAFT_STATE]
			if (currentState && currentState.base_ === value) {
				prepareCopy(state, prop)
				state.copy_![prop] = value
				// The property still holds its base value, so nothing was assigned
				// and nothing was deleted. `false` here reads as a deletion later.
				state.assigned_!.delete(prop)
				return true
			}
			if (
				is(value, current) &&
				(value !== undefined || has(state.base_, prop, state.type_))
			)
				return true
			prepareCopy(state, prop)
			markChanged(state)
		}

		if (
			(state.copy_![prop] === value &&
				// special case: handle new props with value 'undefined'
				(value !== undefined || has(state.copy_, prop, state.type_))) ||
			// special case: NaN
			(Number.isNaN(value) && Number.isNaN(state.copy_![prop]))
		)
			return true

		// @ts-ignore
		state.copy_![prop] = value
		state.assigned_!.set(prop, true)

		handleCrossReference(state, prop, value)
		return true
	},
	deleteProperty(state, prop: string) {
		prepareCopy(state, prop)
		// The `undefined` check is a fast path for pre-existing keys.
		if (peek(state.base_, prop) !== undefined || prop in state.base_) {
			state.assigned_!.set(prop, false)
			markChanged(state)
		} else {
			// if an originally not assigned property was deleted
			state.assigned_!.delete(prop)
		}
		if (state.copy_) {
			delete state.copy_[prop]
		}
		return true
	},
	// Note: We never coerce `desc.value` into an Immer draft, because we can't make
	// the same guarantee in ES5 mode.
	getOwnPropertyDescriptor(state, prop) {
		const owner = latest(state)
		const desc = Reflect.getOwnPropertyDescriptor(owner, prop)
		if (!desc) return desc
		return {
			[WRITABLE]: true,
			[CONFIGURABLE]: state.type_ !== ArchType.Array || prop !== "length",
			[ENUMERABLE]: desc[ENUMERABLE],
			[VALUE]: cachedChild(state, prop) ?? owner[prop]
		}
	},
	defineProperty() {
		die(11)
	},
	getPrototypeOf(state) {
		return getPrototypeOf(state.base_)
	},
	setPrototypeOf() {
		die(12)
	}
}

/**
 * Array drafts
 */

const arrayTraps: ProxyHandler<[ProxyArrayState]> = {
	get(state, prop, receiver) {
		return objectTraps.get!(state[0], prop, receiver)
	},
	has(state, prop) {
		return prop in latest(state[0])
	},
	ownKeys(state) {
		return Reflect.ownKeys(latest(state[0]))
	},
	getOwnPropertyDescriptor(state, prop) {
		return objectTraps.getOwnPropertyDescriptor!(state[0], prop)
	},
	defineProperty() {
		die(11)
	},
	getPrototypeOf(state) {
		return getPrototypeOf(state[0].base_)
	},
	setPrototypeOf() {
		die(12)
	}
}
arrayTraps.deleteProperty = function (state, prop) {
	if (process.env.NODE_ENV !== "production" && isNaN(parseInt(prop as any)))
		die(13)
	// @ts-ignore
	return arrayTraps.set!.call(this, state, prop, undefined)
}
arrayTraps.set = function (state, prop, value) {
	if (
		process.env.NODE_ENV !== "production" &&
		prop !== "length" &&
		isNaN(parseInt(prop as any))
	)
		die(14)
	const arrayState = state[0]
	// Only patch generation reads the dropped indices below; skip the work when
	// patches are not enabled. (`scope_.patches_` is only set once the recipe
	// has run, so it can't tell yet whether this call records patches.)
	if (prop !== "length" || !getOptionalPlugin(PluginPatches))
		return objectTraps.set!.call(this, arrayState, prop, value, arrayState)
	const oldLength = latest(arrayState).length
	const result = objectTraps.set!.call(
		this,
		arrayState,
		prop,
		value,
		arrayState
	)
	// Shrinking `length` drops the tail without going through `deleteProperty`,
	// so mark the dropped base indices as assigned. Otherwise, if the array grows
	// back, patch generation sees no assignment for them and emits no `replace`.
	const end = Math.min(oldLength, arrayState.base_.length)
	for (let i = +value; i < end; i++) arrayState.assigned_!.set("" + i, true)
	return result
}

function cachedChild(state: ProxyState, prop: PropertyKey) {
	if (state.copy_ || state.childDraft_ === undefined) return undefined
	const key = state.type_ === ArchType.Array ? +(prop as string) : prop
	return state.childKey_ === key ? state.childDraft_ : undefined
}

// Access a property without creating an Immer draft.
function peek(draft: Drafted, prop: PropertyKey) {
	const state = draft[DRAFT_STATE]
	if (!state) return draft[prop]
	return cachedChild(state, prop) ?? latest(state)[prop]
}

// Reordering array methods (reverse, sort) from the array-methods plugin run
// natively on `copy_`, which still holds raw base references. This relocates an
// un-drafted base object to a position where it no longer matches `base_[prop]`,
// so the normal positional check above misses it and the get trap would hand back
// the raw base object, breaking the guarantee that the base state is never mutated.
// Detect such a relocated base reference so it is drafted before being exposed.
//
// Membership in `baseRefs_` is what identifies it, not `assigned_`: once elements
// have been reordered, `assigned_` is keyed by index and no longer describes the
// value that now sits there (e.g. a base object relocated onto an index that
// `push` or `unshift` assigned earlier). Objects the user newly assigned are
// never in `baseRefs_`, so they are still returned as-is.
function isRelocatedBaseRef(state: ImmerState, prop: PropertyKey, value: any) {
	if (
		state.type_ !== ArchType.Array ||
		!(state as ProxyArrayState).allIndicesReassigned_ ||
		!isDraftable(value) ||
		value[DRAFT_STATE]
	) {
		return false
	}
	// Built on first use: most producers never read an element after a
	// reordering call, and building the set is O(n)
	const arrayState = state as ProxyArrayState
	return (arrayState.baseRefs_ ??= new Set(arrayState.base_)).has(value)
}

function readPropFromProto(state: ImmerState, source: any, prop: PropertyKey) {
	const desc = getDescriptorFromProto(source, prop)
	return desc
		? VALUE in desc
			? desc[VALUE]
			: // This is a very special case, if the prop is a getter defined by the
				// prototype, we should invoke it with the draft as context!
				desc.get?.call(state.draft_)
		: undefined
}

function getDescriptorFromProto(
	source: any,
	prop: PropertyKey
): PropertyDescriptor | undefined {
	// 'in' checks proto!
	if (!(prop in source)) return undefined
	let proto = getPrototypeOf(source)
	while (proto) {
		const desc = Object.getOwnPropertyDescriptor(proto, prop)
		if (desc) return desc
		proto = getPrototypeOf(proto)
	}
	return undefined
}

export function markChanged(state: ImmerState) {
	let current: ImmerState | undefined = state
	while (current && !current.modified_) {
		current.modified_ = true
		const parent: ImmerState | undefined = current.parent_
		// A parent that only handed out a cached child has no copy yet
		if (parent && !parent.copy_ && parent.type_ < ArchType.Map)
			prepareCopy(parent, current.key_)
		current = parent
	}
}

// `key` is a property being read or written. If it is an integer key, the
// object is probably a lookup table keyed by id, which copies faster another way.
export function prepareCopy(state: ImmerState, key?: PropertyKey) {
	if (!state.copy_) {
		// Actually create the `assigned_` map now that we
		// know this is a modified draft.
		state.assigned_ = new Map()
		state.copy_ = shallowCopy(
			state.base_,
			state.scope_.immer_.useStrictShallowCopy_,
			state.type_ === ArchType.Object && isIndexKey(key)
		)
		const childDraft = (state as ProxyState).childDraft_
		if (childDraft !== undefined) {
			const proxyState = state as ProxyState
			state.copy_[proxyState.childKey_ as any] = childDraft
			proxyState.childKey_ = proxyState.childDraft_ = undefined
		}
	}
}
