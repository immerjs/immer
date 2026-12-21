// Benchmarks modeled on how Redux Toolkit uses Immer: entity adapter
// operations, a sequence of small slice-reducer updates, and RTK Query cache
// updates with patches. Immer versions only.
import * as immer11 from "immer11"
import * as immer11AM from "immer11AM"
import * as immer10Perf from "immer10Perf"
import * as immer10PerfAM from "immer10PerfAM"
import {bench, run, summary} from "mitata"

// BENCH_FILTER: regex matched against scenario names
// BENCH_VERSIONS: comma-separated version keys (see `allVersions`)
const scenarioFilter = process.env.BENCH_FILTER
	? new RegExp(process.env.BENCH_FILTER)
	: null
const includeScenario = name => !scenarioFilter || scenarioFilter.test(name)

// RTK always enables patches (RTK Query needs them)
const allVersions = {immer11, immer11AM, immer10Perf, immer10PerfAM}
for (const lib of Object.values(allVersions)) lib.enablePatches()
immer11AM.enableArrayMethods()
immer10PerfAM.enableArrayMethods()

const selectedVersions = process.env.BENCH_VERSIONS
	? process.env.BENCH_VERSIONS.split(",").map(v => v.trim())
	: Object.keys(allVersions)
for (const v of selectedVersions) {
	if (!allVersions[v]) throw new Error(`Unknown version: ${v}`)
}

function deepFreeze(value) {
	if (value === null || typeof value !== "object" || Object.isFrozen(value))
		return value
	Object.freeze(value)
	for (const key of Object.keys(value)) deepFreeze(value[key])
	return value
}

// Entity adapter operations, following RTK's `createUnsortedStateAdapter`
// and `createSortedStateAdapter`
function createEntityAdapter({produce, isDraft, current}) {
	const selectId = entity => entity.id
	const getCurrent = value => (isDraft(value) ? current(value) : value)
	const operator = mutator => (state, arg) =>
		isDraft(state)
			? (mutator(state, arg), state)
			: produce(state, draft => {
					mutator(draft, arg)
				})

	function addOne(state, entity) {
		const key = selectId(entity)
		if (key in state.entities) return
		state.ids.push(key)
		state.entities[key] = entity
	}
	function addMany(state, entities) {
		for (const entity of entities) addOne(state, entity)
	}
	function setOne(state, entity) {
		const key = selectId(entity)
		if (!(key in state.entities)) state.ids.push(key)
		state.entities[key] = entity
	}
	function setAll(state, entities) {
		state.ids = []
		state.entities = {}
		for (const entity of entities) setOne(state, entity)
	}
	function removeMany(state, keys) {
		let didMutate = false
		for (const key of keys) {
			if (key in state.entities) {
				delete state.entities[key]
				didMutate = true
			}
		}
		if (didMutate) {
			const removed = new Set(keys.map(String))
			state.ids = getCurrent(state.ids).filter(id => !removed.has(String(id)))
		}
	}
	function takeNewKey(keys, update, state) {
		const original = state.entities[update.id]
		if (original === undefined) return false
		const updated = Object.assign({}, original, update.changes)
		const newKey = selectId(updated)
		const hasNewKey = newKey !== update.id
		if (hasNewKey) {
			keys[update.id] = newKey
			delete state.entities[update.id]
		}
		state.entities[newKey] = updated
		return hasNewKey
	}
	function updateMany(state, updates) {
		const newKeys = {}
		const updatesPerEntity = {}
		for (const update of updates) {
			if (update.id in state.entities) {
				updatesPerEntity[update.id] = {
					id: update.id,
					changes: {...updatesPerEntity[update.id]?.changes, ...update.changes}
				}
			}
		}
		const merged = Object.values(updatesPerEntity)
		if (merged.length > 0) {
			const didChangeIds =
				merged.filter(update => takeNewKey(newKeys, update, state)).length > 0
			if (didChangeIds) state.ids = Object.values(state.entities).map(selectId)
		}
	}
	function upsertMany(state, entities) {
		const added = []
		const updated = []
		for (const entity of entities) {
			const id = selectId(entity)
			if (id in state.entities) updated.push({id, changes: entity})
			else added.push(entity)
		}
		updateMany(state, updated)
		addMany(state, added)
	}

	// Sorted adapter
	const compare = (a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : 0)
	function findInsertIndex(sorted, item) {
		let low = 0
		let high = sorted.length
		while (low < high) {
			const middle = (low + high) >>> 1
			if (compare(item, sorted[middle]) < 0) high = middle
			else low = middle + 1
		}
		return low
	}
	function areArraysEqual(a, b) {
		if (a.length !== b.length) return false
		for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
		return true
	}
	function mergeFunction(state, addedItems, appliedUpdates) {
		const currentEntities = getCurrent(state.entities)
		const currentIds = getCurrent(state.ids)
		const stateEntities = state.entities
		let sortedEntities = []
		for (const id of currentIds) {
			const entity = currentEntities[id]
			if (entity) sortedEntities.push(entity)
		}
		const wasPreviouslyEmpty = sortedEntities.length === 0
		for (const item of addedItems) {
			stateEntities[selectId(item)] = item
			if (!wasPreviouslyEmpty) {
				sortedEntities.splice(findInsertIndex(sortedEntities, item), 0, item)
			}
		}
		if (wasPreviouslyEmpty) sortedEntities = addedItems.slice().sort(compare)
		else if (appliedUpdates) sortedEntities.sort(compare)
		const newSortedIds = sortedEntities.map(selectId)
		if (!areArraysEqual(currentIds, newSortedIds)) state.ids = newSortedIds
	}
	function sortedAddMany(state, entities) {
		const existingIds = new Set(getCurrent(state.ids))
		const added = entities.filter(entity => !existingIds.has(selectId(entity)))
		if (added.length !== 0) mergeFunction(state, added)
	}
	function sortedUpdateMany(state, updates) {
		let appliedUpdates = false
		for (const update of updates) {
			const entity = state.entities[update.id]
			if (!entity) continue
			appliedUpdates = true
			Object.assign(entity, update.changes)
		}
		if (appliedUpdates) mergeFunction(state, [], true)
	}

	return {
		addOne: operator(addOne),
		addMany: operator(addMany),
		setAll: operator(setAll),
		updateMany: operator(updateMany),
		upsertMany: operator(upsertMany),
		removeMany: operator(removeMany),
		sortedAddMany: operator(sortedAddMany),
		sortedUpdateMany: operator(sortedUpdateMany)
	}
}

const createEntity = i => ({
	id: i,
	title: "todo " + String(i).padStart(5, "0"),
	completed: false,
	owner: {id: i % 20, name: "user"},
	tags: ["a", "b"]
})

function createEntityState(count) {
	const state = {ids: [], entities: {}}
	for (let i = 0; i < count; i++) {
		const entity = createEntity(i)
		state.ids.push(entity.id)
		state.entities[entity.id] = entity
	}
	return state
}

function createSliceState() {
	return {
		todos: Array.from({length: 20}, (_, i) => ({
			id: i,
			text: "todo " + i,
			completed: false
		})),
		filter: "all",
		counter: {value: 0},
		user: {name: "a", prefs: {theme: "dark", lang: "en"}},
		status: "idle"
	}
}

function createApiState() {
	const queries = {}
	for (let i = 0; i < 20; i++) {
		queries[`getItem(${i})`] = {
			status: "fulfilled",
			endpointName: "getItem",
			requestId: "r" + i,
			originalArgs: i,
			data: {id: i, value: i},
			startedTimeStamp: 1,
			fulfilledTimeStamp: 2
		}
	}
	return {
		queries,
		mutations: {},
		provided: {tags: {}, keys: {}},
		subscriptions: {},
		config: {online: true}
	}
}

function createPayload(count) {
	const items = new Array(count)
	for (let i = 0; i < count; i++) {
		items[i] = {
			id: i,
			title: "item " + i,
			tags: ["a", "b"],
			author: {id: i % 50, name: "user"},
			stats: {views: i, likes: 0}
		}
	}
	return {items, total: count, page: 1}
}

// Base states are built once per freeze setting, outside the timed region.
// Freeze-on runs get deep-frozen bases, like state from an earlier produce.
const stateCache = new Map()
function getStates(freeze) {
	let states = stateCache.get(freeze)
	if (!states) {
		const prepare = freeze ? deepFreeze : value => value
		states = {
			entities: prepare(createEntityState(1000)),
			slice: prepare(createSliceState()),
			api: prepare(createApiState()),
			cachedData: prepare(createPayload(1000))
		}
		stateCache.set(freeze, states)
	}
	return states
}

const newEntities = Array.from({length: 100}, (_, i) => createEntity(5000 + i))
const allEntities = Array.from({length: 1000}, (_, i) => createEntity(i))
const upserts = Array.from({length: 100}, (_, i) =>
	i % 2 ? createEntity(5000 + i) : {...createEntity(i * 7), completed: true}
)
const removeKeys = Array.from({length: 10}, (_, i) => i * 97)
const updates = Array.from({length: 10}, (_, i) => ({
	id: i * 91,
	changes: {completed: true}
}))
const sortedUpdates = Array.from({length: 10}, (_, i) => ({
	id: i * 91,
	changes: {title: "todo z" + i}
}))

const sliceSteps = [
	draft => {
		draft.counter.value++
	},
	draft => {
		draft.todos[5].completed = !draft.todos[5].completed
	},
	draft => {
		draft.todos.push({id: 100, text: "new", completed: false})
	},
	draft => {
		draft.status = "loading"
	},
	draft => {
		draft.user.prefs.theme = "light"
	},
	draft => {
		draft.todos.find(todo => todo.id === 12).text = "edited"
	},
	draft => {
		draft.filter = "done"
	},
	draft => {
		draft.todos.splice(3, 1)
	},
	draft => {
		draft.counter.value += 2
	},
	draft => {
		draft.status = "idle"
	}
]

let timestamp = 0

// Each scenario gets the version's Immer exports, its entity adapter, and
// the base states for the current freeze setting
const scenarios = {
	"entity-addOne": ({adapter}, s) => adapter.addOne(s.entities, newEntities[0]),
	"entity-addMany-100": ({adapter}, s) =>
		adapter.addMany(s.entities, newEntities),
	"entity-setAll-1k": ({adapter}, s) => adapter.setAll(s.entities, allEntities),
	"entity-updateOne": ({adapter}, s) =>
		adapter.updateMany(s.entities, [updates[3]]),
	"entity-updateMany-10": ({adapter}, s) =>
		adapter.updateMany(s.entities, updates),
	"entity-upsertMany-100": ({adapter}, s) =>
		adapter.upsertMany(s.entities, upserts),
	"entity-removeOne": ({adapter}, s) => adapter.removeMany(s.entities, [500]),
	"entity-removeMany-10": ({adapter}, s) =>
		adapter.removeMany(s.entities, removeKeys),
	"sorted-entity-addOne": ({adapter}, s) =>
		adapter.sortedAddMany(s.entities, [newEntities[0]]),
	"sorted-entity-updateOne": ({adapter}, s) =>
		adapter.sortedUpdateMany(s.entities, [sortedUpdates[3]]),
	"sorted-entity-updateMany-10": ({adapter}, s) =>
		adapter.sortedUpdateMany(s.entities, sortedUpdates),
	// Ten small reducer updates, each applied to the previous result
	"slice-sequence": ({lib}, s) => {
		let state = s.slice
		for (const step of sliceSteps) state = lib.produce(state, step)
		return state
	},
	// Query lifecycle: pending, fulfilled with a new 1k-item payload,
	// refetch pending, fulfilled again
	"rtkq-query-lifecycle": ({lib}, s) => {
		const {produce} = lib
		const data = createPayload(1000)
		let state = s.api
		state = produce(state, draft => {
			draft.queries["getList()"] = {
				status: "pending",
				endpointName: "getList",
				requestId: "a",
				originalArgs: undefined,
				startedTimeStamp: ++timestamp
			}
		})
		state = produce(state, draft => {
			const query = draft.queries["getList()"]
			query.status = "fulfilled"
			query.data = data
			query.fulfilledTimeStamp = ++timestamp
		})
		state = produce(state, draft => {
			const query = draft.queries["getList()"]
			query.status = "pending"
			query.requestId = "b"
			query.startedTimeStamp = ++timestamp
		})
		state = produce(state, draft => {
			const query = draft.queries["getList()"]
			query.status = "fulfilled"
			query.fulfilledTimeStamp = ++timestamp
		})
		return state
	},
	// updateQueryData on 1k cached items, then patchQueryData with the
	// patches and the inverse patches (an optimistic update that is undone)
	"rtkq-updateQueryData": ({lib}, s) => {
		const [, patches, inversePatches] = lib.produceWithPatches(
			s.cachedData,
			draft => {
				const item = draft.items.find(item => item.id === 500)
				item.stats.likes++
				item.title = "edited"
			}
		)
		const patched = lib.applyPatches(s.cachedData, patches)
		return lib.applyPatches(patched, inversePatches)
	},
	"rtkq-updateQueryData-push": ({lib}, s) => {
		const [next, , inversePatches] = lib.produceWithPatches(
			s.cachedData,
			draft => {
				draft.items.push({
					id: -1,
					title: "optimistic",
					tags: [],
					author: {id: 0, name: "user"},
					stats: {views: 0, likes: 0}
				})
				draft.total++
			}
		)
		return lib.applyPatches(next, inversePatches)
	}
}

// A real app copies many object shapes, which makes the object spread inside
// Immer's copy code megamorphic in V8. A benchmark that only ever copies a few
// shapes measures a faster path than apps get, so run Immer over varied shapes
// first.
function warmUpShapes(lib) {
	const shapes = Array.from({length: 16}, (_, i) =>
		deepFreeze({
			["p" + i]: {v: 1},
			x: i,
			["q" + i]: [1],
			nested: {["r" + i]: 1}
		})
	)
	for (let round = 0; round < 300; round++) {
		for (const shape of shapes) {
			lib.produce(shape, draft => {
				draft.x++
				draft.nested.z = 1
				lib.current(draft)
			})
		}
	}
}

const contexts = Object.fromEntries(
	selectedVersions.map(version => {
		const lib = allVersions[version]
		warmUpShapes(lib)
		return [version, {lib, adapter: createEntityAdapter(lib)}]
	})
)

for (const [name, scenario] of Object.entries(scenarios)) {
	if (!includeScenario(name)) continue
	summary(function () {
		bench(`${name}: $version (freeze: $freeze)`, function* (args) {
			const context = contexts[args.get("version")]
			const freeze = args.get("freeze")
			const states = getStates(freeze)
			context.lib.setAutoFreeze(freeze)
			yield () => scenario(context, states)
			context.lib.setAutoFreeze(false)
		}).args({version: selectedVersions, freeze: [false, true]})
	})
}

await run()
process.exit(0)
