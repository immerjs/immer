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
	getArchtype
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
		freezeDraftCopies(scope, result)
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
		// Execute all registered draft finalization callbacks
		const {callbacks_} = state
		if (callbacks_) {
			while (callbacks_.length > 0) {
				const callback = callbacks_.pop()!
				callback(rootScope)
			}
		}

		generatePatchesAndFinalize(state, rootScope)
	}

	// By now the root copy has been fully updated throughout its tree
	return state.copy_
}

// we never freeze for a non-root scope; as it would prevent pruning for drafts inside wrapping objects
let shouldAutoFreeze = (scope: ImmerScope) =>
	!scope.parent_ && scope.immer_.autoFreeze_ && scope.canAutoFreeze_

// Freezes the copy of each modified draft that remains in the result.
// Drafts are visited children first, so a copy is shallow-frozen and only the
// values written into it are deep-frozen. Values that came from a frozen base are
// already frozen, so the walk never descends into unchanged subtrees.
function freezeDraftCopies(scope: ImmerScope, result: any) {
	const drafts = scope.drafts_.filter(state => state.modified_)
	const discarded = getDiscardedCopies(scope, result, drafts)
	for (let i = drafts.length - 1; i >= 0; i--) {
		const state = drafts[i]
		const {copy_} = state
		if (!copy_ || isFrozen(copy_) || discarded?.has(copy_)) continue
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

// The usual case needs no tree walk: each modified copy still occupies its
// original slot, all the way to the root. If a draft was moved or removed,
// follow references from the result before freezing any of its copies.
function getDiscardedCopies(
	scope: ImmerScope,
	result: any,
	drafts: ImmerState[]
) {
	for (let i = 1; i < drafts.length; i++) {
		const {parent_, key_, copy_} = drafts[i]
		if (!parent_) continue
		if (
			parent_.type_ === ArchType.Set
				? parent_.copy_!.has(copy_)
				: get(parent_.copy_!, key_!, parent_.type_) === copy_
		)
			continue

		// Only draft copies and new objects that were checked for nested drafts
		// can contain another copy. Unchanged base subtrees need no inspection.
		const unvisited = new Set(scope.handledSet_)
		for (const draft of drafts) {
			unvisited.add(draft.copy_)
		}
		function visit(_key: unknown, value: any) {
			if (unvisited.delete(value)) {
				const strict =
					!scope.handledSet_?.has(value) ||
					scope.immer_.shouldUseStrictIteration()
				each(value, visit, strict)
			}
		}
		visit(undefined, result)
		return unvisited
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

function isArrayIndex(key: string | number) {
	const index = +key
	return index >>> 0 === index && "" + index === "" + key
}

function markStateFinalized(state: ImmerState) {
	state.finalized_ = true
	state.scope_.unfinalizedDrafts_--
}

let isSameScope = (state: ImmerState, rootScope: ImmerScope) =>
	state.scope_ === rootScope

// A reusable empty array to avoid allocations
const EMPTY_LOCATIONS_RESULT: (string | symbol | number)[] = []

// Updates all references to a draft in its parent to the finalized value.
// This handles cases where the same draft appears multiple times in the parent, or has been moved around.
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

	// Slow path: Build reverse mapping of all children
	// to their indices in the parent, so that we can
	// replace all locations where this draft appears.
	// We only have to build this once per parent.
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

// Register a callback to finalize a child draft when the parent draft is finalized.
// This assumes there is a parent -> child relationship between the two drafts,
// and we have a key to locate the child in the parent.
export function registerChildFinalizationCallback(
	parent: ImmerState,
	child: ImmerState,
	key: string | number | symbol
) {
	parent.callbacks_.push(function childCleanup(rootScope) {
		const state: ImmerState = child

		// Can only continue if this is a draft owned by this scope
		if (!state || !isSameScope(state, rootScope)) {
			return
		}

		// Handle potential set value finalization first
		rootScope.mapSetPlugin_?.fixSetContents(state)

		const finalizedValue = getFinalValue(state)

		// Update all locations in the parent that referenced this draft
		updateDraftInParent(parent, state.draft_ ?? state, finalizedValue, key)

		generatePatchesAndFinalize(state, rootScope)
	})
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
				prepareCopy(target)

				const finalizedValue = getFinalValue(state)

				updateDraftInParent(target, value, finalizedValue, key)
			})
		}
	} else if (isDraftable(value)) {
		// Handle non-draft objects that might contain drafts
		target.callbacks_.push(function nestedDraftCleanup() {
			const targetCopy = latest(target)

			// For Sets, check if value is still in the set
			if (target.type_ === ArchType.Set) {
				if (targetCopy.has(value)) {
					// Process the value to replace any nested drafts
					handleValue(value, scope_)
				}
			} else {
				// Maps/objects
				if (get(targetCopy, key, target.type_) === value) {
					if (
						scope_.drafts_.length > 1 &&
						((target as Exclude<ImmerState, SetState>).assigned_!.get(key) ??
							false) === true &&
						target.copy_
					) {
						// This might be a non-draft value that has drafts
						// inside. We do need to recurse here to handle those.
						handleValue(get(target.copy_, key, target.type_), scope_)
					}
				}
			}
		})
	}
}

export function handleValue(target: any, rootScope: ImmerScope) {
	if (!rootScope.immer_.autoFreeze_ && rootScope.unfinalizedDrafts_ < 1) {
		// optimization: if an object is not a draft, and we don't have to
		// deepfreeze everything, and we are sure that no drafts are left in the remaining object
		// cause we saw and finalized all drafts already; we can stop visiting the rest of the tree.
		// This benefits especially adding large data tree's without further processing.
		// See add-data.js perf test
		return target
	}

	const handledSet = (rootScope.handledSet_ ??= new Set())

	// Skip if already handled, frozen, or not draftable
	if (
		isDraft(target) ||
		handledSet.has(target) ||
		!isDraftable(target) ||
		isFrozen(target)
	) {
		return target
	}

	handledSet.add(target)

	// Rebuild Sets from a snapshot so replaced drafts do not remain in the Set
	// and insertion order is preserved when finalized values are added.
	const targetType = getArchtype(target)
	const entries = targetType === ArchType.Set ? new Set(target) : target
	if (targetType === ArchType.Set) target.clear()

	// Process ALL properties/entries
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

					markStateFinalized(state)
				} else if (targetType === ArchType.Set) {
					target.add(value)
				}
			} else {
				if (isDraftable(value)) {
					// Recursively handle nested values
					handleValue(value, rootScope)
				}
				if (targetType === ArchType.Set) target.add(value)
			}
		},
		rootScope.immer_.shouldUseStrictIteration()
	)

	return target
}
