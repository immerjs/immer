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
	shallowCopy,
	StrictMode,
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
	PROTOTYPE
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
			const path = basePath.concat([key])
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

				// See #738, avoid prototype pollution. A plain object can
				// have its own nested "constructor" or "__proto__" data
				// property, and produceWithPatches can generate a path
				// through it; only reject traversal that would reach
				// inherited or non-plain values.
				if (
					(parentType === ArchType.Object || parentType === ArchType.Array) &&
					(p === "__proto__" || p === CONSTRUCTOR)
				) {
					const ownValue = has(base, p) ? get(base, p) : undefined
					if (
						!ownValue ||
						ownValue === Object.prototype ||
						!isDraftable(ownValue)
					)
						die(errorOffset + 3)
				}
				if (isFunction(base) && p === PROTOTYPE) die(errorOffset + 3)
				base = get(base, p)
				if (base === null || !isObjectish(base))
					die(errorOffset + 2, path.join("/"))
			}

			const type = getArchtype(base)
			const value = deepClonePatchValue(
				patch.value,
				(draft as any)[DRAFT_STATE].scope_.immer_.useStrictShallowCopy_
			) // used to clone patch to ensure original patch is not modified, see #411
			const key = path[path.length - 1]
			switch (op) {
				case REPLACE:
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
				case ADD:
					switch (type) {
						case ArchType.Array:
							return key === "-"
								? base.push(value)
								: base.splice(key as any, 0, value)
						case ArchType.Map:
							return base.set(key, value)
						case ArchType.Set:
							return base.add(value)
						default:
							return (base[key] = value)
					}
				case REMOVE:
					switch (type) {
						case ArchType.Array:
							return base.splice(key as any, 1)
						case ArchType.Map:
							return base.delete(key)
						case ArchType.Set:
							return base.delete(patch.value)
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
	function deepClonePatchValue<T>(obj: T, strict: StrictMode): T
	function deepClonePatchValue(obj: any, strict: StrictMode) {
		if (!isDraftable(obj)) return obj
		if (isArray(obj))
			return obj.map(value => deepClonePatchValue(value, strict))
		if (isMap(obj))
			return new Map(
				Array.from(obj.entries()).map(([k, v]) => [
					k,
					deepClonePatchValue(v, strict)
				])
			)
		if (isSet(obj))
			return new Set(
				Array.from(obj).map(value => deepClonePatchValue(value, strict))
			)
		const cloned = shallowCopy(obj, strict)
		each(cloned, (key, value) => {
			if (isObjectish(value)) cloned[key] = deepClonePatchValue(value, strict)
		})
		if (has(obj, immerable)) cloned[immerable] = obj[immerable]
		return cloned
	}

	function clonePatchValueIfNeeded<T>(obj: T): T {
		if (isDraft(obj)) {
			return deepClonePatchValue(
				obj,
				(obj as any)[DRAFT_STATE].scope_.immer_.useStrictShallowCopy_
			)
		} else return obj
	}

	loadPlugin(PluginPatches, {
		applyPatches_,
		generatePatches_,
		generateReplacementPatches_,
		getPath
	})
}
