import {
	PluginArrayMethods,
	latest,
	loadPlugin,
	markChanged,
	prepareCopy,
	handleCrossReference,
	ProxyArrayState,
	is,
	isDraft,
	has,
	DRAFT_STATE
} from "../internal"

/**
 * Methods that directly modify the array in place.
 * All operate on the internal copy. `pop` and `shift` first read their removed
 * value through the normal proxy. `splice` runs on the copy when its start and
 * deleteCount arguments are already numbers (no coercion to observe), and
 * falls back to the normal proxy when an argument needs coercion.
 */
type MutatingArrayMethod =
	| "push"
	| "pop"
	| "shift"
	| "unshift"
	| "splice"
	| "reverse"
	| "sort"

/**
 * Methods that read from the array without modifying it.
 * These fall into distinct categories based on return semantics:
 *
 * **Subset operations** (return drafts - mutations propagate):
 * - `filter`, `slice`: Return array of draft proxies
 * - `find`, `findLast`: Return single draft proxy or undefined
 *
 * **Transform operations** (return base values - mutations don't track):
 * - `concat`, `flat`: Create new structures, not subsets of original
 *
 * **Primitive-returning** (no draft needed):
 * - `findIndex`, `findLastIndex`, `indexOf`, `lastIndexOf`: Return numbers
 * - `some`, `every`, `includes`: Return booleans
 * - `join`, `toString`, `toLocaleString`: Return strings
 */
type NonMutatingArrayMethod =
	| "filter"
	| "slice"
	| "concat"
	| "flat"
	| "find"
	| "findIndex"
	| "findLast"
	| "findLastIndex"
	| "some"
	| "every"
	| "indexOf"
	| "lastIndexOf"
	| "includes"
	| "join"
	| "toString"
	| "toLocaleString"

/** Union of all array operation methods handled by the plugin. */
export type ArrayOperationMethod = MutatingArrayMethod | NonMutatingArrayMethod

/**
 * Enables optimized array method handling for Immer drafts.
 *
 * This plugin overrides array methods to avoid unnecessary Proxy creation during iteration,
 * significantly improving performance for array-heavy operations.
 *
 * **Mutating methods**:
 * Most operate directly on the copy; pop and shift first draft removed values.
 * splice drafts its removed values, then operates on the copy when its start
 * and deleteCount arguments are numbers; arguments that need coercion take the
 * normal proxy path.
 *
 * **Non-mutating methods** fall into categories:
 * - **Subset operations** (filter, slice, find, findLast): Return draft proxies - mutations track
 * - **Transform operations** (concat, flat): Return base values - mutations don't track
 * - **Primitive-returning** (indexOf, includes, some, every, etc.): Return primitives
 *
 * **Important**: Callbacks for overridden methods receive base values, not drafts.
 * This is the core performance optimization.
 *
 * @example
 * ```ts
 * import { enableArrayMethods, produce } from "immer"
 *
 * enableArrayMethods()
 *
 * const next = produce(state, draft => {
 *   // Optimized - no proxy creation per element
 *   draft.items.sort((a, b) => a.value - b.value)
 *
 *   // filter returns drafts - mutations propagate
 *   const filtered = draft.items.filter(x => x.value > 5)
 *   filtered[0].value = 999 // Affects draft.items[originalIndex]
 * })
 * ```
 *
 * @see https://immerjs.github.io/immer/array-methods
 */
export function enableArrayMethods() {
	const SHIFTING_METHODS = new Set<MutatingArrayMethod>(["shift", "unshift"])

	const RESULT_RETURNING_METHODS = new Set<MutatingArrayMethod>([
		"push",
		"pop",
		...SHIFTING_METHODS
	])

	const REORDERING_METHODS = new Set<MutatingArrayMethod>(["reverse", "sort"])

	// Optimized method detection using array-based lookup
	const MUTATING_METHODS = new Set<MutatingArrayMethod>([
		...RESULT_RETURNING_METHODS,
		...REORDERING_METHODS,
		"splice"
	])

	const FIND_METHODS = new Set<NonMutatingArrayMethod>(["find", "findLast"])

	const NON_MUTATING_METHODS = new Set<NonMutatingArrayMethod>([
		"filter",
		"slice",
		"concat",
		"flat",
		...FIND_METHODS,
		"findIndex",
		"findLastIndex",
		"some",
		"every",
		"indexOf",
		"lastIndexOf",
		"includes",
		"join",
		"toString",
		"toLocaleString"
	])

	// Type guard for method detection
	function isMutatingArrayMethod(
		method: string
	): method is MutatingArrayMethod {
		return MUTATING_METHODS.has(method as any)
	}

	function isNonMutatingArrayMethod(
		method: string
	): method is NonMutatingArrayMethod {
		return NON_MUTATING_METHODS.has(method as any)
	}

	function isArrayOperationMethod(
		method: string
	): method is ArrayOperationMethod {
		return isMutatingArrayMethod(method) || isNonMutatingArrayMethod(method)
	}

	function enterOperation(
		state: ProxyArrayState,
		method: ArrayOperationMethod
	) {
		state.operationMethod = method
	}

	function exitOperation(state: ProxyArrayState) {
		state.operationMethod = undefined
	}

	function markArrayChanged(state: ProxyArrayState) {
		markChanged(state)
		state.assigned_!.set("length", true)
	}

	function markAllIndicesReassigned(state: ProxyArrayState) {
		state.allIndicesReassigned_ = true
	}

	function normalizeSliceIndex(index: number, length: number): number {
		if (index < 0) {
			return Math.max(length + index, 0)
		}
		return Math.min(index, length)
	}

	/**
	 * Calls handleCrossReference for each value being inserted into the array,
	 * and marks the corresponding indices as assigned in `assigned_`.
	 *
	 * This ensures nested drafts inside inserted values (e.g. from spreading
	 * a draft object) are properly finalized, matching the behavior of the
	 * proxy set trap which calls handleCrossReference on every assignment.
	 *
	 * Without this, values containing draft proxies (like `{...state[0]}`)
	 * pushed via the array methods plugin would have their nested drafts
	 * revoked during finalization without being replaced by final values.
	 *
	 * The index is stringified because the proxy traps only ever see property
	 * names, so `assigned_` is keyed by string everywhere else. A numeric key
	 * would be invisible to the readers that look indices up by name, such as
	 * patch generation.
	 */
	function handleInsertedValues(
		state: ProxyArrayState,
		startIndex: number,
		values: any[]
	) {
		for (let i = 0; i < values.length; i++) {
			const index = "" + (startIndex + i)
			state.assigned_!.set(index, true)
			handleCrossReference(state, index, values[i])
		}
	}

	/**
	 * Handles mutating operations that add/remove elements (push, pop, shift, unshift).
	 *
	 * Operates directly on `state.copy_` without creating per-element proxies.
	 * For shifting methods (shift, unshift), marks all indices as reassigned since
	 * indices shift.
	 *
	 * @returns The native method result.
	 */
	function handleSimpleOperation(
		state: ProxyArrayState,
		method: string,
		args: any[]
	) {
		// Detect no-op calls before creating a copy so structural sharing is
		// preserved: push/unshift with no arguments add nothing, and pop/shift
		// on an empty array remove nothing. The check must happen before
		// prepareCopy - a stray copy_ on an unmodified state would be picked
		// up by finalization of a parent Set and break identity there.
		const isInsert = method === "push" || method === "unshift"
		if (isInsert ? args.length === 0 : latest(state).length === 0) {
			// Match the native return values: push/unshift return the
			// (unchanged) length, pop/shift on an empty array return undefined
			return isInsert ? latest(state).length : undefined
		}

		prepareCopy(state)

		// For push/unshift, capture the length before the operation
		// so we can compute insertion indices for handleCrossReference
		const lengthBefore = state.copy_!.length

		const result = (state.copy_! as any)[method](...args)

		markArrayChanged(state)

		// Handle index reassignment for shifting methods
		if (SHIFTING_METHODS.has(method as MutatingArrayMethod)) {
			markAllIndicesReassigned(state)
		}

		if (isInsert) {
			handleInsertedValues(state, method === "push" ? lengthBefore : 0, args)
		}
		return result
	}

	/**
	 * Handles reordering operations (reverse, sort) that change element order.
	 *
	 * Operates directly on `state.copy_` and marks all indices as reassigned
	 * since element positions change. Does not mark length as changed since
	 * these operations preserve array length.
	 *
	 * @returns The draft proxy for method chaining.
	 */
	function handleReorderingOperation(
		state: ProxyArrayState,
		method: string,
		args: any[]
	) {
		// Reordering an array with fewer than two elements cannot change it,
		// so preserve structural sharing and skip copying (see
		// handleSimpleOperation for why this must run before prepareCopy).
		if (latest(state).length <= 1) return state.draft_

		prepareCopy(state)
		const copy = state.copy_!
		copy[method as "sort" | "reverse"](...args)
		markAllIndicesReassigned(state)
		markChanged(state)
		return state.draft_
	}

	/**
	 * Lets the native method operate on the draft proxy. Used for splice
	 * arguments that need coercion: `valueOf`/`toString` can observe or mutate
	 * the draft, which the proxy path preserves.
	 */
	function spliceThroughProxy(state: ProxyArrayState, args: any[]) {
		const previousOperation = state.operationMethod
		state.operationMethod = undefined
		try {
			return Reflect.apply(Array.prototype.splice, state.draft_, args)
		} finally {
			state.operationMethod = previousOperation
		}
	}

	/**
	 * ECMAScript ToIntegerOrInfinity for an argument that is already a number:
	 * NaN and zeroes become 0, fractions truncate toward zero, and infinities
	 * stay as they are.
	 */
	function toIntegerOrInfinity(value: number): number {
		return value !== value || value === 0 ? 0 : Math.trunc(value)
	}

	/**
	 * Whether replacing `deleteCount === inserted.length` elements at
	 * `actualStart` with `inserted` would actually write a different value,
	 * mirroring the proxy set trap's equality checks. `removed` holds the
	 * current draft view of each replaced index, as returned by proxy reads.
	 */
	function spliceChangesValues(
		state: ProxyArrayState,
		actualStart: number,
		inserted: any[],
		removed: any[]
	): boolean {
		const source = latest(state)
		for (let i = 0; i < inserted.length; i++) {
			const value = inserted[i]
			const current = removed[i]
			// Same value (including NaN), except undefined over a hole: the
			// set trap treats that as adding a property.
			if (
				is(value, current) &&
				(value !== undefined || has(source, actualStart + i, state.type_))
			) {
				continue
			}
			// Once the draft is modified the set trap compares with === (plus
			// the NaN case already covered above).
			if (state.modified_ && value === current) continue
			// Assigning a drafted element's base value back to its slot is
			// ignored by the set trap while the draft is still unmodified.
			if (
				!state.modified_ &&
				isDraft(current) &&
				current[DRAFT_STATE].base_ === value
			) {
				continue
			}
			return true
		}
		return false
	}

	/**
	 * Handles splice().
	 *
	 * When the start and deleteCount arguments are already numbers, argument
	 * coercion has no observable side effects, so the operation runs directly
	 * on the internal copy (like push/unshift). That avoids reading and writing
	 * every shifted element through the proxy traps, which eagerly drafts each
	 * moved element — the dominant cost on large arrays. Any other argument
	 * falls back to the native method on the proxy, preserving coercion
	 * semantics.
	 *
	 * Only the removed items are drafted, as the proxy read path would. The
	 * array is marked as fully reassigned so moved base references are drafted
	 * lazily and patch generation behaves like shift/unshift.
	 */
	function handleSpliceOperation(state: ProxyArrayState, args: any[]) {
		const numericArgs =
			args.length === 0 ||
			(typeof args[0] === "number" &&
				(args.length < 2 || typeof args[1] === "number"))
		if (!numericArgs) return spliceThroughProxy(state, args)

		const length = latest(state).length
		const relativeStart = args.length === 0 ? 0 : toIntegerOrInfinity(args[0])
		const actualStart =
			relativeStart < 0
				? Math.max(length + relativeStart, 0)
				: Math.min(relativeStart, length)

		let deleteCount: number
		let inserted: any[] = []
		if (args.length === 0) {
			deleteCount = 0
		} else if (args.length === 1) {
			deleteCount = length - actualStart
		} else {
			deleteCount = Math.min(
				Math.max(toIntegerOrInfinity(args[1]), 0),
				length - actualStart
			)
			inserted = args.slice(2)
		}

		if (deleteCount === 0 && inserted.length === 0) {
			// No-op calls must not copy, so structural sharing is preserved
			return []
		}

		// Reading through the draft returns drafts for draftable base elements
		// and raw values for assigned/external ones, matching the removed array
		// the native method builds from proxy reads.
		const removed: any[] = []
		for (let i = actualStart; i < actualStart + deleteCount; i++) {
			removed.push(state.draft_[i])
		}

		// Replacing a range with the values already there is a no-op: the proxy
		// set trap ignores writes of an equal value. Skip the copy and change
		// bookkeeping so structural sharing is preserved, matching the behavior
		// without the plugin.
		if (
			deleteCount === inserted.length &&
			!spliceChangesValues(state, actualStart, inserted, removed)
		) {
			return removed
		}

		prepareCopy(state)
		if (inserted.length > 0) {
			state.copy_!.splice(actualStart, deleteCount, ...inserted)
		} else {
			state.copy_!.splice(actualStart, deleteCount)
		}

		markArrayChanged(state)
		markAllIndicesReassigned(state)
		if (inserted.length > 0) {
			handleInsertedValues(state, actualStart, inserted)
		}
		return removed
	}

	/**
	 * Creates an interceptor function for a specific array method.
	 *
	 * The interceptor wraps array method calls to:
	 * 1. Set `state.operationMethod` flag during execution (allows proxy `get` trap
	 *    to detect we're inside an optimized method and skip proxy creation)
	 * 2. Route to appropriate handler based on method type
	 * 3. Clean up the operation flag in `finally` block
	 *
	 * The `operationMethod` flag is the key mechanism that enables the proxy's `get`
	 * trap to return base values instead of creating nested proxies during iteration.
	 *
	 * @param state - The proxy array state
	 * @param originalMethod - Name of the array method being intercepted
	 * @returns Interceptor function that handles the method call
	 */
	function createMethodInterceptor(
		state: ProxyArrayState,
		originalMethod: string
	) {
		if (FIND_METHODS.has(originalMethod as NonMutatingArrayMethod)) {
			// A dedicated closure with fixed parameters is about twice as fast
			// as going through the generic interceptor below
			const forward = originalMethod === "find"
			return function interceptedFind(
				predicate: (value: any, index: number, array: any[]) => unknown,
				thisArg?: unknown
			) {
				if (state.childDraft_ !== undefined) prepareCopy(state)
				const source = latest(state)
				const length = source.length
				for (
					let i = forward ? 0 : length - 1;
					i >= 0 && i < length;
					i += forward ? 1 : -1
				) {
					if (predicate.call(thisArg, source[i], i, source)) {
						return state.draft_[i]
					}
				}
				return undefined
			}
		}
		if (!isMutatingArrayMethod(originalMethod)) {
			const method = originalMethod as NonMutatingArrayMethod
			return function interceptedNonMutating(...args: any[]) {
				return handleNonMutatingOperation(state, method, args)
			}
		}
		return function interceptedMethod(...args: any[]) {
			const method = originalMethod
			if (method === "splice") {
				return handleSpliceOperation(state, args)
			}
			if (method === "pop" || method === "shift") {
				// Draft only the removed item before mutating the internal copy.
				const length = latest(state).length
				if (length > 0) {
					const previousOperation = state.operationMethod
					state.operationMethod = undefined
					try {
						void state.draft_[method === "pop" ? length - 1 : 0]
					} finally {
						state.operationMethod = previousOperation
					}
				}
			}

			// Enter operation mode - this flag tells the proxy's get trap to return
			// base values instead of creating nested proxies during iteration
			enterOperation(state, method)

			try {
				// Direct method dispatch - no configuration lookup needed
				if (RESULT_RETURNING_METHODS.has(method)) {
					return handleSimpleOperation(state, method, args)
				}
				if (REORDERING_METHODS.has(method)) {
					return handleReorderingOperation(state, method, args)
				}
			} finally {
				// Always exit operation mode - must be in finally to handle exceptions
				exitOperation(state)
			}
		}
	}

	/**
	 * Handles non-mutating array methods with different return semantics.
	 *
	 * **Subset operations** return draft proxies for mutation tracking:
	 * - `filter`, `slice`: Return `state.draft_[i]` for each selected element
	 * - `find`, `findLast`: Return `state.draft_[i]` for the found element
	 *
	 * This allows mutations on returned elements to propagate back to the draft:
	 * ```ts
	 * const filtered = draft.items.filter(x => x.value > 5)
	 * filtered[0].value = 999 // Mutates draft.items[originalIndex]
	 * ```
	 *
	 * **Transform operations** return base values (no draft tracking):
	 * - `concat`, `flat`: These create NEW arrays rather than selecting subsets.
	 *   Since the result structure differs from the original, tracking mutations
	 *   back to specific draft indices would be impractical/impossible.
	 *
	 * **Primitive operations** return the native result directly:
	 * - `indexOf`, `includes`, `some`, `every`, `join`, etc.
	 *
	 * @param state - The proxy array state
	 * @param method - The non-mutating method name
	 * @param args - Arguments passed to the method
	 * @returns Drafts for subset operations, base values for transforms, primitives otherwise
	 */
	function handleNonMutatingOperation(
		state: ProxyArrayState,
		method: NonMutatingArrayMethod,
		args: any[]
	) {
		// Searches like indexOf compare against drafts, so a child draft held
		// outside `copy_` has to be moved into it first
		if (state.childDraft_ !== undefined) prepareCopy(state)
		const source = latest(state)

		// Methods that return arrays with selected items - need to return drafts
		if (method === "filter") {
			const predicate = args[0]
			const thisArg = args[1]
			const result: any[] = []

			// First pass: call predicate on base values to determine which items pass
			const length = source.length
			for (let i = 0; i < length; i++) {
				if (predicate.call(thisArg, source[i], i, source)) {
					// Only create draft for items that passed the predicate
					result.push(state.draft_[i])
				}
			}

			return result
		}

		if (method === "slice") {
			const rawStart = args[0] ?? 0
			const rawEnd = args[1] ?? source.length

			// Normalize negative indices
			const start = normalizeSliceIndex(rawStart, source.length)
			const end = normalizeSliceIndex(rawEnd, source.length)

			const result: any[] = []

			// Return drafts for items in the slice range
			for (let i = start; i < end; i++) {
				result.push(state.draft_[i])
			}

			return result
		}

		// For other methods, call on base array directly:
		// - indexOf, includes, join, toString: Return primitives, no draft needed
		// - concat, flat: Return NEW arrays (not subsets). Elements are base values.
		//   This is intentional - concat/flat create new data structures rather than
		//   selecting subsets of the original, making draft tracking impractical.
		return source[method as keyof typeof Array.prototype](...args)
	}

	loadPlugin(PluginArrayMethods, {
		createMethodInterceptor,
		isArrayOperationMethod,
		isMutatingArrayMethod
	})
}
