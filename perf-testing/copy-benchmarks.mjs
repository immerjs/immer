// Microbenchmarks for the plain-object copy in `shallowCopy`: object spread
// vs `Object.assign({}, base)` across key types, sizes and source states.
// Immer isn't imported, so this needs no build and runs on any engine:
//   node --expose-gc copy-benchmarks.mjs
//   bun copy-benchmarks.mjs
// COPY_FILTER: regex matched against case names like "int|1000|chain"
// Results vary by run; repeat in separate processes before drawing conclusions.
import {randomUUID} from "node:crypto"

const caseFilter = process.env.COPY_FILTER
	? new RegExp(process.env.COPY_FILTER)
	: null

// One copy function per method, shared by every shape, like `shallowCopy`
function copySpread(o) {
	return {...o}
}
function copyAssign(o) {
	return Object.assign({}, o)
}
const methods = {spread: copySpread, assign: copyAssign}

const keyMakers = {
	// RTK entity tables with numeric ids
	int: i => i,
	// string ids built by concatenation
	"id-str": i => "id-" + i,
	guid: () => randomUUID(),
	named: i => "field" + i
}

function build(shape, n) {
	const o = {}
	if (shape === "mixed") {
		// a few named fields plus integer keys
		o.status = "idle"
		o.error = null
		o.meta = {}
		for (let i = 0; i < n - 3; i++) o[i] = {id: i}
		return o
	}
	if (shape === "mixed-str") {
		for (let i = 0; i < n; i++) o[i % 2 ? i : "id-" + i] = {id: i}
		return o
	}
	if (shape === "literal") {
		// small object literal with a stable hidden class
		return {id: 1, title: "t", done: false, tags: [], meta: {}, value: 3}
	}
	const makeKey = keyMakers[shape]
	for (let i = 0; i < n; i++) o[makeKey(i)] = {id: i}
	return o
}

// - plain: a newly built object
// - frozen: the same, frozen
// - chain: the steady state of repeated `produce` calls with auto-freeze,
//   where each base is the frozen copy of the previous one with one key
//   replaced
function source(shape, n, mode, copy) {
	const o = build(shape, n)
	if (mode === "plain") return o
	if (mode === "frozen") return Object.freeze(o)
	let current = Object.freeze(o)
	const keys = Object.keys(o)
	for (let i = 0; i < 5; i++) {
		const next = copy(current)
		next[keys[i % keys.length]] = {id: -i}
		current = Object.freeze(next)
	}
	return current
}

// Without a polymorphic warmup both copy sites stay specialized to the
// first shape they see, and look several times cheaper than they are in
// Immer, which copies many shapes through one function.
let sink = 0
const warmupObjects = []
for (const shape of ["int", "id-str", "named", "mixed", "literal"])
	for (const n of [2, 5, 9, 33, 200]) warmupObjects.push(build(shape, n))
for (let k = 0; k < 20; k++)
	warmupObjects.push({["k" + k]: k, x: 1, ["y" + k]: 2})
for (let r = 0; r < 3000; r++)
	for (const o of warmupObjects) {
		sink += Object.keys(copySpread(o)).length & 1
		sink += Object.keys(copyAssign(o)).length & 1
	}

function collectGarbage() {
	if (typeof Bun !== "undefined") Bun.gc(true)
	else globalThis.gc?.()
}

// Median µs per copy over 7 batches of about 8 ms each
function time(copy, o) {
	let reps = 1
	for (;;) {
		const start = performance.now()
		for (let i = 0; i < reps; i++) sink += copy(o) === o ? 1 : 0
		if (performance.now() - start > 8) break
		reps *= 2
	}
	const samples = []
	for (let b = 0; b < 7; b++) {
		const start = performance.now()
		for (let i = 0; i < reps; i++) sink += copy(o) === o ? 1 : 0
		samples.push(((performance.now() - start) * 1000) / reps)
	}
	samples.sort((a, b) => a - b)
	return samples[3]
}

const cases = [["literal", 6]]
for (const shape of ["int", "id-str", "guid", "named", "mixed", "mixed-str"])
	for (const n of [4, 16, 100, 1000, 10000]) cases.push([shape, n])

const engine =
	typeof Bun !== "undefined" ? `Bun ${Bun.version}` : `Node ${process.version}`
console.log(`${engine}: µs per copy, median of 7 batches\n`)
const rows = []
for (const [shape, n] of cases) {
	for (const mode of ["plain", "frozen", "chain"]) {
		const name = `${shape}|${n}|${mode}`
		if (caseFilter && !caseFilter.test(name)) continue
		const result = {}
		for (const [method, copy] of Object.entries(methods)) {
			const o = source(shape, n, mode, copy)
			collectGarbage()
			result[method] = time(copy, o)
		}
		rows.push({
			shape,
			keys: n,
			source: mode,
			spread: +result.spread.toPrecision(3),
			assign: +result.assign.toPrecision(3),
			"spread / assign": +(result.spread / result.assign).toFixed(2)
		})
	}
}
console.table(rows)
if (sink === 0.5) console.log(sink)
