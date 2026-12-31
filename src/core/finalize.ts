import {
	ImmerScope,
	DRAFT_STATE,
	isDraftable,
	NOTHING,
	PatchPath,
	each,
	freeze,
	ImmerState,
	isDraft,
	SetState,
	set,
	ArchType,
	getPlugin,
	die,
	revokeScope,
	isFrozen,
	get,
	Patch,
	latest,
	prepareCopy,
	getFinalValue,
	getValue,
	ProxyArrayState,
	getArchtype,
	isArray,
	isArrayIndex,
	getPrototypeOf
} from "../internal"

export function processResult(result: any, scope: ImmerScope) {
	scope.unfinalizedDrafts_ = scope.drafts_.length
	const baseDraft = scope.drafts_![0].draft_
	const isReplaced = result !== undefined && result !== baseDraft

	if (isReplaced) {
		if (baseDraft[DRAFT_STATE].modified_) {
			revokeScope(scope)
			die(4)
		}
		if (isDraftable(result)) {
			// Finalize the result in case it contains (or is) a subset of the draft.
			result = finalize(scope, result)
		}
		const {patchPlugin_} = scope
		if (patchPlugin_) {
			patchPlugin_.generateReplacementPatches_(
				baseDraft[DRAFT_STATE].base_,
				result,
				scope
			)
		}
	} else {
		// Finalize the base draft.
		result = finalize(scope, baseDraft)
	}

	if (shouldAutoFreeze(scope)) {
		freezeDraftCopies(scope)
		freeze(result, true)
	}

	revokeScope(scope)
	if (scope.patches_) {
		scope.patchListener_!(scope.patches_, scope.inversePatches_!)
	}
	return result !== NOTHING ? result : undefined
}

function finalize(rootScope: ImmerScope, value: any) {
	// Don't recurse in tho recursive data structures
	if (isFrozen(value)) return value

	const state: ImmerState = value[DRAFT_STATE]
	if (!state) {
		return handleValue(value, rootScope)
	}

	// Never finalize drafts owned by another scope
	if (!isSameScope(state, rootScope)) {
		return value
	}

	// Unmodified draft, return the (frozen) original
	if (!state.modified_) {
		return state.base_
	}

	if (!state.finalized_) {
		finalizeDrafts(rootScope, state.callbacks_)

		generatePatchesAndFinalize(state, rootScope)
	}

	// By now the root copy has been fully updated throughout its tree
	return state.copy_
}

// we never freeze for a non-root scope; as it would prevent pruning for drafts inside wrapping objects
let shouldAutoFreeze = (scope: ImmerScope) =>
	!scope.parent_ && scope.immer_.autoFreeze_

// Freezes the copy of every modified draft once all finalization callbacks have run.
// Drafts are visited children first, so a copy is shallow-frozen and only the
// values written into it are deep-frozen. Values that came from a frozen base are
// already frozen, so the walk never descends into unchanged subtrees.
function freezeDraftCopies(scope: ImmerScope) {
	const drafts = scope.drafts_
	for (let i = drafts.length - 1; i >= 0; i--) {
		const state = drafts[i]
		const {copy_} = state
		// Skip drafts detached from the produced state: their parent no
		// longer references them, so freezing them would freeze values
		// that never end up in the result.
		if (state.parent_ && state.parent_.copy_) {
			const __pc = state.parent_.copy_
			let __present
			if (__pc instanceof Map) __present = __pc.get(state.key_) === copy_
			else if (__pc instanceof Set) __present = __pc.has(copy_ as any)
			else __present = __pc[state.key_ as any] === copy_
			if (!__present) continue
		}
		if (!state.modified_ || !copy_ || isFrozen(copy_)) continue
		if (!isFrozen(state.base_) || state.type_ === ArchType.Set) {
			freeze(copy_, true)
			continue
		}
		const {assigned_} = state
		if (
			state.type_ === ArchType.Array &&
			(state as ProxyArrayState).allIndicesReassigned_
		) {
			// After a reordering array method, the assigned keys no longer match the values
			if (hasAssignedIndex(assigned_!)) {
				freeze(copy_, true)
				continue
			}
		} else if (assigned_) {
			assigned_.forEach((isAssigned, key) => {
				if (isAssigned && isWalkedByFreeze(state, copy_, key))
					freeze(get(copy_, key, state.type_), true)
			})
		}
		freeze(copy_)
	}
}

function hasAssignedIndex(assigned: Map<unknown, boolean>) {
	for (const [key, isAssigned] of assigned) {
		if (isAssigned && key !== "length") return true
	}
	return false
}

// Matches the keys that a deep `freeze` visits
function isWalkedByFreeze(state: ImmerState, copy: object, key: unknown) {
	switch (state.type_) {
		case ArchType.Map:
			return true
		case ArchType.Array:
			return isArrayIndex(key as string | number)
		default:
			return (
				typeof key === "string" &&
				Object.prototype.propertyIsEnumerable.call(copy, key)
			)
	}
}

function markStateFinalized(state: ImmerState) {
	state.finalized_ = true
	state.scope_.unfinalizedDrafts_--
}

// Marks a draft that walkValue replaced inside new data as finalized.
// While recording patches, a modified draft is left for finalizeDrafts, which
// still has to emit its patches. A draft that is referenced more than once must
// be counted once, or the walk of other new data is skipped too early.
function markReplacedDraft(state: ImmerState, rootScope: ImmerScope) {
	if (!state.finalized_ && !(state.modified_ && rootScope.patches_)) {
		markStateFinalized(state)
	}
}

let isSameScope = (state: ImmerState, rootScope: ImmerScope) =>
	state.scope_ === rootScope

// A reusable empty array to avoid allocations
const EMPTY_LOCATIONS_RESULT: (string | symbol | number)[] = []

// When a child draft is finalized, its parent's copy may still hold the draft
// proxy. This swaps it for the child's final value. The child knows the key it
// was created under, but the recipe may have moved it, stored it under several
// keys, or replaced it, so a miss at that key means searching the parent.
// A full search reads every key of the parent, which dominates the cost of a
// small update to a large object or array, so cheaper checks run first:
// - Still at the original key: set it there and stop.
// - Array parent, 16 or fewer drafts in the scope: replace every occurrence
//   with a native indexOf loop. After 4 searches, use the key map below.
// - Plain object parent (loose iteration, no symbol keys): check a snapshot of
//   Object.values() taken on the first miss.
//   - Not in it: the draft was replaced, so stop. The last miss is cached,
//     because repeated assignments can report the same draft more than once.
//   - In it: the draft was moved, so use the key map below.
//   - After 16 searches: stop for good if the snapshot holds no drafts,
//     otherwise use the key map below.
// - Otherwise: build a map from each draft to its keys, once per parent, and
//   set every key the draft is under.
export function updateDraftInParent(
	parent: ImmerState,
	draftValue: any,
	finalizedValue: any,
	originalKey?: string | number | symbol
): void {
	const parentCopy = latest(parent)
	const parentType = parent.type_

	// Fast path: Check if draft is still at original key
	if (originalKey !== undefined) {
		const currentValue = get(parentCopy, originalKey, parentType)
		if (currentValue === draftValue) {
			// Still at original location, just update it
			set(parentCopy, originalKey, finalizedValue, parentType)
			return
		}
	}

	// With many drafts, one key map is cheaper than many indexOf scans.
	if (
		parentType === ArchType.Array &&
		!parent.draftLocations_ &&
		parent.scope_.drafts_.length <= 16
	) {
		parent.draftLocations_ = {values_: parentCopy, remaining_: 4}
	}

	if (
		!parent.draftLocations_ &&
		parentType === ArchType.Object &&
		!parent.scope_.immer_.useStrictShallowCopy_ &&
		!Object.getOwnPropertySymbols(parentCopy).length
	) {
		parent.draftLocations_ = {
			values_: Object.values(parentCopy),
			remaining_: 16
		}
	}

	if (parent.draftLocations_ && !(parent.draftLocations_ instanceof Map)) {
		const cache = parent.draftLocations_
		if (cache.absent_ === draftValue) return
		if (cache.remaining_ > 0) {
			cache.remaining_--
			if (parentType === ArchType.Array) {
				let from = 0
				while (
					(from = Array.prototype.indexOf.call(
						parentCopy,
						draftValue,
						from
					)) !== -1
				) {
					parentCopy[from++] = finalizedValue
				}
				return
			}
			if (!cache.values_.includes(draftValue)) {
				cache.absent_ = draftValue
				return
			}
		} else if (parentType === ArchType.Object && !cache.values_.some(isDraft)) {
			parent.draftLocations_ = new Map()
			return
		}
		parent.draftLocations_ = undefined
	}

	// Slow path: map every draft in the parent to the keys it is under.
	if (!parent.draftLocations_) {
		const draftLocations = (parent.draftLocations_ = new Map())

		// Use `each` which works on Arrays, Maps, and Objects
		each(parentCopy, (key, value) => {
			if (isDraft(value)) {
				const keys = draftLocations.get(value) || []
				keys.push(key)
				draftLocations.set(value, keys)
			}
		})
	}

	// Look up all locations where this draft appears
	const locations =
		parent.draftLocations_.get(draftValue) ?? EMPTY_LOCATIONS_RESULT

	// Update all locations
	for (const location of locations) {
		set(parentCopy, location, finalizedValue, parentType)
	}
}

// Replaces every draft in the scope with its final value, then generates patches.
// Drafts are visited newest first, so children are replaced before their parents.
// Patches are generated after all replacements, so no copy still holds a draft.
function finalizeDrafts(
	rootScope: ImmerScope,
	callbacks: ((scope: ImmerScope) => void)[]
) {
	const drafts = rootScope.drafts_
	const mapSetPlugin = rootScope.mapSetPlugin_
	for (let i = drafts.length - 1; i >= 0; i--) {
		const state = drafts[i]
		mapSetPlugin?.fixSetContents(state)
		const parent = state.parent_
		// A parent without a copy is unmodified and keeps its base value
		if (parent?.copy_ && state.key_ !== undefined) {
			updateDraftInParent(
				parent,
				state.draft_,
				getFinalValue(state),
				state.key_
			)
		}
	}

	while (callbacks.length > 0) {
		callbacks.pop()!(rootScope)
	}

	const {patchPlugin_} = rootScope
	for (let i = drafts.length - 1; i >= 0; i--) {
		const state = drafts[i]
		if (state.parent_ && state.key_ !== undefined) {
			generatePatchesAndFinalize(state, rootScope)
		} else if (state.modified_ && patchPlugin_) {
			patchPlugin_.generatePatches_(state, [], rootScope)
		}
	}
}

function generatePatchesAndFinalize(state: ImmerState, rootScope: ImmerScope) {
	const shouldFinalize =
		state.modified_ &&
		!state.finalized_ &&
		(state.type_ === ArchType.Set ||
			(state.type_ === ArchType.Array &&
				(state as ProxyArrayState).allIndicesReassigned_) ||
			(state.assigned_?.size ?? 0) > 0)

	if (shouldFinalize) {
		const {patchPlugin_} = rootScope
		if (patchPlugin_) {
			const basePath = patchPlugin_!.getPath(state)

			if (basePath) {
				patchPlugin_!.generatePatches_(state, basePath, rootScope)
			}
		}

		markStateFinalized(state)
	}
}

export function handleCrossReference(
	target: ImmerState,
	key: string | number | symbol,
	value: any
) {
	const {scope_} = target
	// Check if value is a draft from this scope
	if (isDraft(value)) {
		const state: ImmerState = value[DRAFT_STATE]
		if (isSameScope(state, scope_)) {
			// Register callback to update this location when the draft finalizes

			state.callbacks_.push(function crossReferenceCleanup() {
				// Update the target location with finalized value
				prepareCopy(target, key)

				const finalizedValue = getFinalValue(state)

				updateDraftInParent(target, value, finalizedValue, key)
			})
		}
	} else if (isDraftable(value)) {
		// Handle non-draft objects that might contain drafts
		target.callbacks_.push(function nestedDraftCleanup() {
			// Skip detached drafts: if this draft's parent no longer
			// references it, its values never end up in the result.
			if (target.parent_ && target.parent_.copy_) {
				const __tpc = target.parent_.copy_
				let __tpresent
				if (__tpc instanceof Map)
					__tpresent = __tpc.get(target.key_) === target.copy_
				else if (__tpc instanceof Set)
					__tpresent = __tpc.has(target.copy_ as any)
				else __tpresent = __tpc[target.key_ as any] === target.copy_
				if (!__tpresent) return
			}
			const targetCopy = latest(target)

			// For Sets, check if value is still in the set
			if (target.type_ === ArchType.Set) {
				if (targetCopy.has(value)) {
					// Process the value to replace any nested drafts
					handleValue(value, scope_)
				}
			} else {
				// Maps/objects/arrays
				if (scope_.drafts_.length < 2 || !target.copy_) return
				const {assigned_, allIndicesReassigned_} = target as ProxyArrayState
				if (
					get(targetCopy, key, target.type_) === value
						? assigned_!.get(key) === true
						: // The array methods plugin moves elements on the copy directly,
							// so the value may no longer be at the index it was inserted at.
							allIndicesReassigned_ && targetCopy.includes(value)
				) {
					// This might be a non-draft value that has drafts
					// inside. We do need to recurse here to handle those.
					handleValue(
						value,
						scope_,
						isWalkedByFreeze(target, target.copy_, key)
					)
				}
			}
		})
	}
}

export function handleValue(
	target: any,
	rootScope: ImmerScope,
	freezable = true
) {
	if (!rootScope.immer_.autoFreeze_ && rootScope.unfinalizedDrafts_ < 1) {
		// optimization: if an object is not a draft, and we don't have to
		// deepfreeze everything, and we are sure that no drafts are left in the remaining object
		// cause we saw and finalized all drafts already; we can stop visiting the rest of the tree.
		// This benefits especially adding large data tree's without further processing.
		// See add-data.js perf test
		return target
	}
	if (!isDraft(target) && isDraftable(target)) {
		const strict = rootScope.immer_.shouldUseStrictIteration()
		// The deep freeze in processResult visits the same keys, so freezing here
		// lets it stop at this object instead of walking the subtree a second time.
		const doFreeze = freezable && !strict && shouldAutoFreeze(rootScope)
		walkValue(
			target,
			rootScope,
			doFreeze ? undefined : (rootScope.handledSet_ ??= new Set()),
			strict,
			doFreeze
		)
	}
	return target
}

// Walks new data that the recipe put into a draft, such as
// `draft.list = [...draft.list, item]`. Draft copies are finalized by their own
// callbacks, but a draft can also sit inside a value that was never drafted,
// and only a walk finds it. Each draft from this scope is replaced by its final
// value, and when freezing, each new object is frozen as it is visited.
// `root` must be draftable and not a draft. Uses an explicit stack, so deep
// data cannot overflow the call stack.
//
// Each object takes one of three paths:
// - Arrays: indexed loop.
// - Plain objects: for-in loop.
// - Everything else (Maps, Sets, draftable class instances, and all objects in
//   strict mode): the generic `each` loop.
// The first two cover nearly all RTK-style data and avoid the callback and key
// array that `each` creates per object. Children are pushed without checking
// whether they are draftable; the check happens when they are popped.
function walkValue(
	root: any,
	rootScope: ImmerScope,
	handledSet: Set<any> | undefined,
	strict: boolean,
	doFreeze: boolean
) {
	const stack: any[] = [root]
	while (stack.length) {
		const target = stack.pop()
		// When freezing, each object is frozen before its children are visited,
		// so isFrozen alone stops cycles and shared subtrees.
		if (isFrozen(target) || handledSet?.has(target)) continue

		if (!strict) {
			// Both loops below: skip primitives, replace drafts from this scope,
			// leave drafts from an outer produce alone, and push other objects.
			if (isArray(target)) {
				const length = target.length
				let hasObjects = false
				for (let i = 0; i < length; i++) {
					const value = target[i]
					if (value === null || typeof value !== "object") continue
					hasObjects = true
					const state: ImmerState | undefined = value[DRAFT_STATE]
					if (state) {
						if (isSameScope(state, rootScope)) {
							const finalValue = getFinalValue(state)
							target[i] = finalValue
							markReplacedDraft(state, rootScope)
							// target is frozen below, so the final deep freeze will not reach an
							// unmodified draft's base through it. Modified copies are frozen in
							// freezeDraftCopies.
							if (doFreeze && !state.modified_) stack.push(finalValue)
						}
					} else {
						stack.push(value)
					}
				}
				// A small object with no nested objects is cheaper to walk again than
				// to track, and cannot be part of a cycle.
				if (handledSet && (hasObjects || length > 8)) handledSet.add(target)
				if (doFreeze) Object.freeze(target)
				continue
			}

			if (getPrototypeOf(target) === Object.prototype) {
				let hasObjects = false
				let count = 0
				for (const key in target) {
					count++
					const value = target[key]
					if (value === null || typeof value !== "object") continue
					hasObjects = true
					const state: ImmerState | undefined = value[DRAFT_STATE]
					if (state) {
						if (isSameScope(state, rootScope)) {
							const finalValue = getFinalValue(state)
							target[key] = finalValue
							markReplacedDraft(state, rootScope)
							if (doFreeze && !state.modified_) stack.push(finalValue)
						}
					} else {
						stack.push(value)
					}
				}
				if (handledSet && (hasObjects || count > 8)) handledSet.add(target)
				if (doFreeze) Object.freeze(target)
				continue
			}

			// Immer does not look inside class instances without [immerable].
			if (!isDraftable(target)) continue
		}

		const targetType = getArchtype(target)
		// Rebuild Sets from a snapshot so replaced drafts do not remain in the Set
		// and insertion order is preserved when finalized values are added.
		handledSet?.add(target)
		const entries = targetType === ArchType.Set ? new Set(target) : target
		if (targetType === ArchType.Set) target.clear()

		each(
			entries,
			(key, value) => {
				if (
					value === null ||
					(typeof value !== "object" && typeof value !== "function")
				) {
					if (targetType === ArchType.Set) target.add(value)
				} else if (isDraft(value)) {
					const state: ImmerState = value[DRAFT_STATE]
					if (isSameScope(state, rootScope)) {
						// Replace draft with finalized value
						const updatedValue = getFinalValue(state)
						set(target, key, updatedValue, targetType)
						markReplacedDraft(state, rootScope)
						if (doFreeze && !state.modified_) stack.push(updatedValue)
					} else if (targetType === ArchType.Set) {
						target.add(value)
					}
				} else {
					if (isDraftable(value)) stack.push(value)
					if (targetType === ArchType.Set) target.add(value)
				}
			},
			strict
		)
		if (doFreeze) freeze(target)
	}
}
