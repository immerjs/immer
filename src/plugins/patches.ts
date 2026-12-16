import {immerable} from "../immer"
import {
	ImmerState,
	Patch,
	SetState,
	ProxyArrayState,
	MapState,
	ProxyObjectState,
	PatchPath,
	get,
	each,
	has,
	getArchtype,
	getPrototypeOf,
	isSet,
	isMap,
	loadPlugin,
	ArchType,
	die,
	isDraft,
	isDraftable,
	NOTHING,
	errors,
	DRAFT_STATE,
	getProxyDraft,
	ImmerScope,
	isObjectish,
	isFunction,
	CONSTRUCTOR,
	PluginPatches,
	isArray,
	PROTOTYPE,
	getValue,
	latest
} from "../internal"

export function enablePatches() {
	const errorOffset = 16
	if (process.env.NODE_ENV !== "production") {
		errors.push(
			'Sets cannot have "replace" patches.',
			function (op: string) {
				return "Unsupported patch operation: " + op
			},
			function (path: string) {
				return "Cannot apply patch, path doesn't resolve: " + path
			},
			"Patching reserved attributes like __proto__, prototype and constructor is not allowed"
		)
	}

	function getPath(target: ImmerState, path: PatchPath = []): PatchPath | null {
		let state = target
		while (true) {
			// Step 1: Check if state has a stored key
			if (state.key_ !== undefined) {
				// Step 2: Validate the key is still valid in parent

				const parentCopy = state.parent_!.copy_ ?? state.parent_!.base_
				const proxyDraft = getProxyDraft(get(parentCopy, state.key_!))
				const valueAtKey = get(parentCopy, state.key_!)

				if (valueAtKey === undefined) {
					return null
				}

				// Check if the value at the key is still related to this draft
				// It should be either the draft itself or the copy. The base means the
				// original value was written back, which discards this draft's changes
				if (valueAtKey !== state.draft_ && valueAtKey !== state.copy_) {
					return null // Value was replaced with something else
				}
				if (proxyDraft != null && proxyDraft.base_ !== state.base_) {
					return null // Different draft
				}

				// Step 3: Handle Set case specially
				const isSet = state.parent_!.type_ === ArchType.Set
				let key: string | number

				if (isSet) {
					// For Sets, find the index in the drafts_ map
					const setParent = state.parent_ as SetState
					key = Array.from(setParent.drafts_.keys()).indexOf(state.key_)
				} else {
					key = state.key_ as string | number
				}

				// Step 4: Validate key still exists in parent
				if (!((isSet && parentCopy.size > key) || has(parentCopy, key))) {
					return null // Key deleted
				}

				// Once an array's elements have been shifted or reordered, a child's index
				// no longer matches its position in the base. The array generates a patch
				// for every index that changed (carrying the finalized child), so a nested
				// patch at the child's new index is redundant and, for an index past the
				// base length, points at a path that does not exist yet when it is applied.
				if (
					state.parent_!.type_ === ArchType.Array &&
					(state.parent_ as ProxyArrayState).allIndicesReassigned_
				) {
					return null
				}

				// Step 5: Add key to path
				path.push(key)
			}

			if (!state.parent_) break
			state = state.parent_
		}

		// Step 7: At root - reverse path and validate
		path.reverse()

		try {
			// Validate path can be resolved from ROOT
			resolvePath(state.copy_, path)
		} catch (e) {
			return null // Path invalid
		}

		return path
	}

	// NEW: Add resolvePath helper function
	function resolvePath(base: any, path: PatchPath): any {
		let current = base
		for (let i = 0; i < path.length - 1; i++) {
			const key = path[i]
			current = get(current, key)
			if (!isObjectish(current) || current === null) {
				throw new Error(`Cannot resolve path at '${path.join("/")}'`)
			}
		}
		return current
	}

	const REPLACE = "replace"
	const ADD = "add"
	const REMOVE = "remove"
	const cloneOrigins = new WeakMap<object, any>()
	const originsWithClones = new WeakSet<object>()

	function isWeakKey(value: any): value is object {
		return !!value && (isObjectish(value) || isFunction(value))
	}

	function unwrapDraftBase(value: any) {
		return getProxyDraft(value)?.base_ ?? value
	}

	function trackCloneOrigin(cloned: any, original: any) {
		if (cloned !== original && isWeakKey(cloned)) {
			const raw = getValue(original)
			const origin = (isWeakKey(raw) && cloneOrigins.get(raw)) || raw
			cloneOrigins.set(cloned, origin)
			if (isWeakKey(origin)) originsWithClones.add(origin)
			return origin
		}
	}

	function indexSetOriginEntry(index: Map<any, any[]>, origin: any, item: any) {
		const list = index.get(origin)
		if (list) list.push(item)
		else index.set(origin, [item])
	}

	function generatePatches_(
		state: ImmerState,
		basePath: PatchPath,
		scope: ImmerScope
	): void {
		const processed = (state.scope_.processedForPatches_ ??= new Set())
		if (processed.has(state)) {
			return
		}

		processed.add(state)

		const {patches_, inversePatches_} = scope

		switch (state.type_) {
			case ArchType.Object:
			case ArchType.Map:
				return generatePatchesFromAssigned(
					state,
					basePath,
					patches_!,
					inversePatches_!
				)
			case ArchType.Array:
				return generateArrayPatches(
					state,
					basePath,
					patches_!,
					inversePatches_!
				)
			case ArchType.Set:
				return generateSetPatches(
					state as any as SetState,
					basePath,
					patches_!,
					inversePatches_!
				)
		}
	}

	function generateArrayPatches(
		state: ProxyArrayState,
		basePath: PatchPath,
		patches: Patch[],
		inversePatches: Patch[]
	) {
		let {base_, assigned_} = state
		let copy_ = state.copy_!

		// Reduce complexity by ensuring `base` is never longer.
		if (copy_.length < base_.length) {
			// @ts-ignore
			;[base_, copy_] = [copy_, base_]
			;[patches, inversePatches] = [inversePatches, patches]
		}

		const baseLength = base_.length
		const pushReplace = (i: number) => {
			const copiedItem = copy_[i]
			const baseItem = base_[i]
			if (copiedItem === baseItem) return
			const childState = copiedItem?.[DRAFT_STATE]
			if (childState && childState.modified_) {
				// Skip - let the child generate its own patches
				return
			}
			const path = basePath.concat([i])
			patches.push({
				op: REPLACE,
				path,
				// Need to maybe clone it, as it can in fact be the original value
				// due to the base/copy inversion at the start of this function
				value: clonePatchValueIfNeeded(copiedItem)
			})
			inversePatches.push({
				op: REPLACE,
				path,
				value: clonePatchValueIfNeeded(baseItem)
			})
		}

		// Process replaced indices.
		if (state.allIndicesReassigned_ === true) {
			for (let i = 0; i < baseLength; i++) pushReplace(i)
		} else if (assigned_) {
			// Visit only the assigned indices, in ascending order, instead of
			// scanning the whole array
			const indices: number[] = []
			assigned_.forEach((isAssigned, key) => {
				const i = +key
				if (isAssigned && i < baseLength && "" + i === key) indices.push(i)
			})
			if (indices.length > 1) indices.sort((x, y) => x - y)
			for (let j = 0; j < indices.length; j++) pushReplace(indices[j])
		}

		// Process added indices.
		for (let i = base_.length; i < copy_.length; i++) {
			const path = basePath.concat([i])
			patches.push({
				op: ADD,
				path,
				// Need to maybe clone it, as it can in fact be the original value
				// due to the base/copy inversion at the start of this function
				value: clonePatchValueIfNeeded(copy_[i])
			})
		}
		for (let i = copy_.length - 1; base_.length <= i; --i) {
			const path = basePath.concat([i])
			inversePatches.push({
				op: REMOVE,
				path
			})
		}
	}

	// This is used for both Map objects and normal objects.
	function generatePatchesFromAssigned(
		state: MapState | ProxyObjectState,
		basePath: PatchPath,
		patches: Patch[],
		inversePatches: Patch[]
	) {
		const {base_, copy_, type_} = state
		each(state.assigned_!, (key, assignedValue) => {
			const origValue = get(base_, key, type_)
			const value = get(copy_!, key, type_)
			const op = !assignedValue ? REMOVE : has(base_, key) ? REPLACE : ADD
			if (origValue === value && op === REPLACE) return
			const path = basePath.concat(key as any)
			patches.push(
				op === REMOVE
					? {op, path}
					: {op, path, value: clonePatchValueIfNeeded(value)}
			)
			inversePatches.push(
				op === ADD
					? {op: REMOVE, path}
					: op === REMOVE
						? {op: ADD, path, value: clonePatchValueIfNeeded(origValue)}
						: {op: REPLACE, path, value: clonePatchValueIfNeeded(origValue)}
			)
		})
	}

	function generateSetPatches(
		state: SetState,
		basePath: PatchPath,
		patches: Patch[],
		inversePatches: Patch[]
	) {
		let {base_, copy_} = state
		const newInverse: Patch[] = []

		let i = 0
		base_.forEach((value: any) => {
			if (!copy_!.has(value)) {
				const path = basePath.concat([i])
				patches.push({
					op: REMOVE,
					path,
					value
				})
				newInverse.push({
					op: ADD,
					path,
					value
				})
			}
			i++
		})
		i = 0
		copy_!.forEach((value: any) => {
			if (!base_.has(value)) {
				const path = basePath.concat([i])
				patches.push({
					op: ADD,
					path,
					value
				})
				newInverse.push({
					op: REMOVE,
					path,
					value
				})
			}
			i++
		})
		for (let j = newInverse.length - 1; j >= 0; j--)
			inversePatches.push(newInverse[j])
	}

	function generateReplacementPatches_(
		baseValue: any,
		replacement: any,
		scope: ImmerScope
	): void {
		const {patches_, inversePatches_} = scope
		patches_!.push({
			op: REPLACE,
			path: [],
			value: replacement === NOTHING ? undefined : replacement
		})
		inversePatches_!.push({
			op: REPLACE,
			path: [],
			value: baseValue
		})
	}

	function applyPatches_<T>(draft: T, patches: readonly Patch[]): T {
		let setOriginIndexes: Map<any, Map<any, any[]>> | undefined

		function getSetOriginIndex(set: any): Map<any, any[]> {
			if (!setOriginIndexes) setOriginIndexes = new Map()
			let index = setOriginIndexes.get(set)
			if (!index) {
				index = new Map()
				const state = getProxyDraft(set) as SetState | null
				const entries: Set<any> = state ? latest(state) : set
				entries.forEach(item => {
					const raw = unwrapDraftBase(item)
					if (isWeakKey(raw)) {
						const origin = cloneOrigins.get(raw)
						if (origin !== undefined) {
							indexSetOriginEntry(index!, origin, item)
						}
					}
				})
				setOriginIndexes.set(set, index)
			}
			return index
		}

		function hasByOrigin(set: any, rawValue: any, tryDirect: boolean): boolean {
			if (tryDirect && set.has(rawValue)) return true
			const targetOrigin = cloneOrigins.get(rawValue) ?? rawValue
			if (targetOrigin !== rawValue && set.has(targetOrigin)) return true
			if (!originsWithClones.has(targetOrigin)) return false
			const index = getSetOriginIndex(set)
			const list = index.get(targetOrigin)
			if (list) {
				for (let i = list.length - 1; i >= 0; i--) {
					if (set.has(list[i])) return true
					list.splice(i, 1)
				}
				index.delete(targetOrigin)
			}
			return false
		}

		function hasInSet(set: any, value: any): boolean {
			if (set.has(value)) return true
			if (!isWeakKey(value)) return false
			const rawValue = getValue(value)
			return hasByOrigin(set, rawValue, rawValue !== value)
		}

		function deleteByOrigin(
			set: any,
			rawValue: any,
			tryDirect: boolean
		): boolean {
			if (tryDirect && set.delete(rawValue)) return true
			const targetOrigin = cloneOrigins.get(rawValue) ?? rawValue
			if (targetOrigin !== rawValue && set.delete(targetOrigin)) return true
			if (!originsWithClones.has(targetOrigin)) return false
			const index = getSetOriginIndex(set)
			const list = index.get(targetOrigin)
			if (list) {
				while (list.length > 0) {
					const match = list.pop()!
					if (set.delete(match)) {
						if (list.length === 0) index.delete(targetOrigin)
						return true
					}
				}
				index.delete(targetOrigin)
			}
			return false
		}

		function deleteFromSet(set: any, value: any): boolean {
			if (set.delete(value)) return true
			if (!isWeakKey(value)) return false
			const draftState = getProxyDraft(value)
			if (draftState) {
				if (draftState.modified_ && deleteByOrigin(set, draftState.copy_, true))
					return true
				return deleteByOrigin(set, draftState.base_, true)
			}
			return deleteByOrigin(set, value, false)
		}

		patches.forEach(patch => {
			const {path, op} = patch

			let base: any = draft
			for (let i = 0; i < path.length - 1; i++) {
				const parentType = getArchtype(base)
				let p = path[i]
				if (
					typeof p !== "string" &&
					typeof p !== "number" &&
					typeof p !== "symbol"
				) {
					p = "" + p
				}

				// See #738, avoid prototype pollution
				if (
					(parentType === ArchType.Object || parentType === ArchType.Array) &&
					(p === "__proto__" || p === CONSTRUCTOR)
				)
					die(errorOffset + 3)
				if (isFunction(base) && p === PROTOTYPE) die(errorOffset + 3)
				base = get(base, p)
				if (base === null || !isObjectish(base))
					die(errorOffset + 2, path.join("/"))
			}

			const type = getArchtype(base)
			const key = path[path.length - 1]
			switch (op) {
				case REPLACE: {
					const value = deepClonePatchValue(patch.value) // used to clone patch to ensure original patch is not modified, see #411
					switch (type) {
						case ArchType.Map:
							return base.set(key, value)
						/* istanbul ignore next */
						case ArchType.Set:
							die(errorOffset)
						default:
							// if value is an object, then it's assigned by reference
							// in the following add or remove ops, the value field inside the patch will also be modifyed
							// so we use value from the cloned patch
							// @ts-ignore
							return (base[key] = value)
					}
				}
				case ADD: {
					if (type === ArchType.Set && hasInSet(base, patch.value)) return
					const value = deepClonePatchValue(patch.value) // used to clone patch to ensure original patch is not modified, see #411
					switch (type) {
						case ArchType.Array:
							return key === "-"
								? base.push(value)
								: base.splice(key as any, 0, value)
						case ArchType.Map:
							return base.set(key, value)
						case ArchType.Set: {
							const origin = trackCloneOrigin(value, patch.value)
							base.add(value)
							if (origin !== undefined) {
								const index = setOriginIndexes?.get(base)
								if (index) indexSetOriginEntry(index, origin, value)
							}
							return base
						}
						default:
							return (base[key] = value)
					}
				}
				case REMOVE:
					switch (type) {
						case ArchType.Array:
							return base.splice(key as any, 1)
						case ArchType.Map:
							return base.delete(key)
						case ArchType.Set:
							return deleteFromSet(base, patch.value)
						default:
							return delete base[key]
					}
				default:
					die(errorOffset + 1, op)
			}
		})

		return draft
	}

	// optimize: this is quite a performance hit, can we detect intelligently when it is needed?
	// E.g. auto-draft when new objects from outside are assigned and modified?
	// (See failing test when deepClone just returns obj)
	function deepClonePatchValue<T>(obj: T): T
	function deepClonePatchValue(obj: any) {
		if (!isDraftable(obj)) return obj
		if (isArray(obj)) return obj.map(deepClonePatchValue)
		if (isMap(obj))
			return new Map(
				Array.from(obj.entries()).map(([k, v]) => [k, deepClonePatchValue(v)])
			)
		if (isSet(obj)) {
			const cloned = new Set()
			obj.forEach(entry => {
				const clonedEntry = deepClonePatchValue(entry)
				trackCloneOrigin(clonedEntry, entry)
				cloned.add(clonedEntry)
			})
			return cloned
		}
		const cloned = Object.create(getPrototypeOf(obj))
		for (const key in obj) cloned[key] = deepClonePatchValue(obj[key])
		if (has(obj, immerable)) cloned[immerable] = obj[immerable]
		return cloned
	}

	function clonePatchValueIfNeeded<T>(obj: T): T {
		if (isDraft(obj)) {
			return deepClonePatchValue(obj)
		} else return obj
	}

	loadPlugin(PluginPatches, {
		applyPatches_,
		generatePatches_,
		generateReplacementPatches_,
		getPath
	})
}
