import {
	DRAFT_STATE,
	DRAFTABLE,
	Objectish,
	Draft,
	AnyObject,
	AnyMap,
	AnySet,
	ImmerState,
	ArchType,
	die,
	StrictMode
} from "../internal"

const O = Object

export const getPrototypeOf = O.getPrototypeOf

export const CONSTRUCTOR = "constructor"
export const PROTOTYPE = "prototype"

export const CONFIGURABLE = "configurable"
export const ENUMERABLE = "enumerable"
export const WRITABLE = "writable"
export const VALUE = "value"

/** Returns true if the given value is an Immer draft */
/*#__PURE__*/
export let isDraft = (value: any): boolean => !!value && !!value[DRAFT_STATE]

/**
 * Returns true if the given value is an Immer draft that has been modified,
 * either directly or through one of its nested drafts. Modifications made to
 * a nested draft mark all of its parent drafts as modified as well, so this
 * also reports modifications that happened anywhere inside the given draft.
 * Returns false for values that are not drafts.
 */
/*#__PURE__*/
export function isModified(value: any): boolean {
	if (!isDraft(value)) return false
	return value[DRAFT_STATE].modified_
}

/** Returns true if the given value can be drafted by Immer */
/*#__PURE__*/
export function isDraftable(value: any): boolean {
	if (!value || (typeof value !== "object" && typeof value !== "function"))
		return false
	return (
		isArray(value) ||
		isPlainObject(value) ||
		!!value[DRAFTABLE] ||
		!!value[CONSTRUCTOR]?.[DRAFTABLE] ||
		isMap(value) ||
		isSet(value)
	)
}

const objectCtorString = O[PROTOTYPE][CONSTRUCTOR].toString()
const cachedCtorStrings = new WeakMap()
/*#__PURE__*/
export function isPlainObject(value: any): boolean {
	if (!value || !isObjectish(value)) return false
	const proto = getPrototypeOf(value)
	if (proto === null || proto === O[PROTOTYPE]) return true

	const Ctor = O.hasOwnProperty.call(proto, CONSTRUCTOR) && proto[CONSTRUCTOR]
	if (Ctor === Object) return true

	if (!isFunction(Ctor)) return false

	let ctorString = cachedCtorStrings.get(Ctor)
	if (ctorString === undefined) {
		ctorString = Function.toString.call(Ctor)
		cachedCtorStrings.set(Ctor, ctorString)
	}

	return ctorString === objectCtorString
}

/** Get the underlying object that is represented by the given draft */
/*#__PURE__*/
export function original<T>(value: Draft<T>): T
export function original(value: Draft<any>): any {
	if (!isDraft(value)) die(15, value)
	return value[DRAFT_STATE].base_
}

/**
 * Each iterates a map, set or array.
 * Or, if any other kind of object, all of its own properties.
 *
 * @param obj The object to iterate over
 * @param iter The iterator function
 * @param strict When true (default), includes symbols and non-enumerable properties.
 *               When false, uses looseiteration over only enumerable string properties.
 */
export function each<T extends Objectish>(
	obj: T,
	iter: (key: string | number, value: any, source: T) => void,
	strict?: boolean
): void
export function each(obj: any, iter: any, strict: boolean = true) {
	const type = getArchtype(obj)
	if (type === ArchType.Object) {
		// If strict, we do a full iteration including symbols and non-enumerable properties
		// Otherwise, we only iterate enumerable string properties for performance
		const keys = strict ? Reflect.ownKeys(obj) : O.keys(obj)
		for (let i = 0; i < keys.length; i++) {
			const key = keys[i]
			iter(key, obj[key], obj)
		}
	} else if (type === ArchType.Array) {
		for (let i = 0; i < obj.length; i++) iter(i, obj[i], obj)
	} else {
		obj.forEach((entry: any, index: any) => iter(index, entry, obj))
	}
}

/*#__PURE__*/
export function getArchtype(thing: any): ArchType {
	const state: undefined | ImmerState = thing[DRAFT_STATE]
	return state
		? state.type_
		: isArray(thing)
			? ArchType.Array
			: isMap(thing)
				? ArchType.Map
				: isSet(thing)
					? ArchType.Set
					: ArchType.Object
}

/*#__PURE__*/
export let has = (
	thing: any,
	prop: PropertyKey,
	type = getArchtype(thing)
): boolean =>
	type === ArchType.Map
		? thing.has(prop)
		: O[PROTOTYPE].hasOwnProperty.call(thing, prop)

/*#__PURE__*/
export let get = (
	thing: AnyMap | AnyObject,
	prop: PropertyKey,
	type = getArchtype(thing)
): any =>
	// @ts-ignore
	type === ArchType.Map ? thing.get(prop) : thing[prop]

/*#__PURE__*/
export let set = (
	thing: any,
	propOrOldValue: PropertyKey,
	value: any,
	type = getArchtype(thing)
) => {
	if (type === ArchType.Map) thing.set(propOrOldValue, value)
	else if (type === ArchType.Set) {
		thing.add(value)
	} else thing[propOrOldValue] = value
}

/*#__PURE__*/
export function is(x: any, y: any): boolean {
	// From: https://github.com/facebook/fbjs/blob/c69904a511b900266935168223063dd8772dfc40/packages/fbjs/src/core/shallowEqual.js
	if (x === y) {
		return x !== 0 || 1 / x === 1 / y
	} else {
		return x !== x && y !== y
	}
}

export let isArray = Array.isArray

/*#__PURE__*/
export let isMap = (target: any): target is AnyMap => target instanceof Map

/*#__PURE__*/
export let isSet = (target: any): target is AnySet => target instanceof Set

export let isObjectish = (target: any) => typeof target === "object"

export let isFunction = (target: any): target is Function =>
	typeof target === "function"

export let isBoolean = (target: any): target is boolean =>
	typeof target === "boolean"

export function isArrayIndex(value: string | number): value is number | string {
	const n = +value
	return n >>> 0 === n && "" + n === "" + value
}

export let getProxyDraft = <T extends any>(value: T): ImmerState | null => {
	if (!isObjectish(value)) return null
	return (value as {[DRAFT_STATE]: any})?.[DRAFT_STATE]
}

/*#__PURE__*/
export let latest = (state: ImmerState): any => state.copy_ || state.base_

export let getValue = <T extends object>(value: T): T => {
	const proxyDraft = getProxyDraft(value)
	// Use the copy only if the draft was actually modified. An unmodified
	// draft can still have a copy_ (e.g. the get trap caches child drafts
	// there), and using it would both break structural sharing and leak
	// soon-to-be-revoked child drafts into the result.
	return proxyDraft ? getFinalValue(proxyDraft) : value
}

export let getFinalValue = (state: ImmerState): any =>
	state.modified_ ? state.copy_ : state.base_

const arrayValues = Array[PROTOTYPE][Symbol.iterator]

export const isIndexKey = (key: unknown): boolean =>
	typeof key === "string" && key.charCodeAt(0) - 48 < 10 && isArrayIndex(key)

/*#__PURE__*/
export function shallowCopy(
	base: any,
	strict: StrictMode,
	indexKeys?: boolean
) {
	if (isMap(base)) {
		return new Map(base)
	}
	if (isSet(base)) {
		return new Set(base)
	}
	if (isArray(base)) {
		// V8's `slice` is very slow on frozen arrays, while spread is not.
		// Spread goes through the iterator and turns holes into `undefined`.
		// Holes are only preserved in strict mode, since scanning for them
		// costs more than the copy itself.
		if (
			O.isFrozen(base) &&
			O.getPrototypeOf(base) === Array[PROTOTYPE] &&
			base[Symbol.iterator] === arrayValues &&
			(strict !== true || !base.includes(undefined))
		) {
			return [...base]
		}
		return Array[PROTOTYPE].slice.call(base)
	}

	const isPlain = isPlainObject(base)

	if (strict === true || (strict === "class_only" && !isPlain)) {
		// Perform a strict copy. Plain data properties are assigned directly,
		// which is much faster than building and applying a descriptor map.
		const proto = getPrototypeOf(base)
		const isSafeProto = proto === O[PROTOTYPE] || proto === null
		const baseIsDraft = isDraft(base)
		const keys = Reflect.ownKeys(base)
		const copy: any = proto === O[PROTOTYPE] ? {} : O.create(proto)
		for (let i = 0; i < keys.length; i++) {
			const key: any = keys[i]
			if (key === DRAFT_STATE) continue
			const desc = O.getOwnPropertyDescriptor(base, key)!
			// like object.assign, we will read any _own_, get/set accessors. This helps in dealing
			// with libraries that trap values, like mobx or vue
			// unlike object.assign, non-enumerables will be copied as well
			// A draft's descriptors hold undrafted base values, so read those as well
			if (
				desc.get ||
				desc.set ||
				(baseIsDraft && desc[ENUMERABLE] && typeof key === "string")
			) {
				O.defineProperty(copy, key, {
					[CONFIGURABLE]: true,
					[WRITABLE]: true, // could live with !!desc.set as well here...
					[ENUMERABLE]: desc[ENUMERABLE],
					[VALUE]: base[key]
				})
			} else if (
				isSafeProto &&
				desc[ENUMERABLE] &&
				(desc[CONFIGURABLE] || desc[WRITABLE] === false) &&
				key !== "__proto__"
			) {
				copy[key] = desc[VALUE]
			} else {
				if (desc[WRITABLE] === false) {
					desc[WRITABLE] = true
					desc[CONFIGURABLE] = true
				}
				O.defineProperty(copy, key, desc)
			}
		}
		return copy
	} else {
		// perform a sloppy copy
		const proto = getPrototypeOf(base)
		if (proto !== null && isPlain) {
			// Spread and `Object.assign` copy the same own enumerable properties,
			// but engines optimize them differently, so which one is faster
			// depends on the keys:
			// - When the written key is an integer key, assign is consistently
			//   faster than spread, by a wide margin in V8 and by several times in
			//   JavaScriptCore. That holds for new, frozen and repeatedly copied
			//   frozen objects, at every size, including objects that mix named
			//   and integer keys.
			// - For named keys, including string ids and GUIDs, neither wins
			//   across engines. V8 tends to favor assign for small objects and
			//   JavaScriptCore favors spread, and both cost about the same on
			//   large tables. Whether the source is frozen doesn't change this.
			// So we use assign only when the key being written is an index key,
			// the one cheap signal that wins on every engine we measured. Checking
			// every key would add a full key scan to each copy.
			// `__proto__` must be defined, not assigned, so it always uses spread.
			// `perf-testing/copy-benchmarks.mjs` measures these cases.
			return indexKeys && !O[PROTOTYPE].hasOwnProperty.call(base, "__proto__")
				? O.assign({}, base)
				: {...base}
		}
		const obj = O.create(proto)
		return O.assign(obj, base)
	}
}

/**
 * Freezes draftable objects. Returns the original object.
 * By default freezes shallowly, but if the second argument is `true` it will freeze recursively.
 *
 * @param obj
 * @param deep
 */
export function freeze<T>(obj: T, deep?: boolean): T
export function freeze<T>(obj: any, deep: boolean = false): T {
	if (!freezeShallow(obj) || !deep) return obj
	// Iterative so deeply nested data cannot overflow the call stack.
	// See #590, don't recurse into non-enumerable / Symbol properties when freezing
	const stack: any[] = [obj]
	function freezeChild(value: unknown) {
		if (freezeShallow(value)) stack.push(value)
	}
	while (stack.length) {
		const cur = stack.pop()
		const type = getArchtype(cur)
		if (type < ArchType.Map) {
			const keys = type === ArchType.Object ? O.keys(cur) : undefined
			const length = keys ? keys.length : cur.length
			for (let i = 0; i < length; i++) {
				freezeChild(cur[keys ? keys[i] : i])
			}
		} else {
			cur.forEach(freezeChild)
		}
	}
	return obj
}

// Freezes one object; returns false if it was skipped.
function freezeShallow(obj: any): boolean {
	if (isFrozen(obj) || isDraft(obj) || !isDraftable(obj)) return false
	if (getArchtype(obj) > 1 /* Map or Set */) {
		O.defineProperties(obj, {
			set: dontMutateMethodOverride,
			add: dontMutateMethodOverride,
			clear: dontMutateMethodOverride,
			delete: dontMutateMethodOverride
		})
		if (isMap(obj))
			O.defineProperties(obj, {
				getOrInsert: dontMutateMethodOverride,
				getOrInsertComputed: dontMutateMethodOverride
			})
	}
	O.freeze(obj)
	return true
}

function dontMutateFrozenCollections() {
	die(2)
}

const dontMutateMethodOverride = {
	[VALUE]: dontMutateFrozenCollections
}

export function isFrozen(obj: any): boolean {
	// Fast path: primitives and null/undefined are always "frozen"
	if (obj === null || !isObjectish(obj)) return true
	return O.isFrozen(obj)
}
