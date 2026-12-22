# Immer Performance Testing

This directory contains performance testing tools for Immer, allowing you to benchmark different versions of Immer and analyze CPU profiles to identify performance bottlenecks.

## Setup

1. **Install dependencies** (in this directory):

   ```bash
   yarn install
   ```

2. **Build Immer first**:

   ```bash
   yarn build-immer
   ```

3. **Build the benchmark bundle**:
   ```bash
   yarn build
   ```

Alternately, you can rebuild both Immer and the benchmarking script:

```bash
yarn build-with-latest
```

## Usage

### Running Benchmarks

To run the performance benchmarks:

```bash
# Run basic benchmarks, with relative version speed comparisons
yarn benchmark

# Run the benchmarks, but also generate a CPU profile
yarn profile
```

Environment variables:

- `BENCH_FILTER`: regex matched against scenario names, e.g. `BENCH_FILTER='^10k-' yarn benchmark`
- `BENCH_VERSIONS`: comma-separated versions to run, e.g. `BENCH_VERSIONS=immer10Perf,immer10PerfAM,mutative`. Default: `immer11,immer10Perf,immer10PerfAM,mutative` (plus `vanilla`, which always runs as the baseline). Other selectable versions: `immer5`–`immer10` (npm releases), `immer11AM`, `mutativeCompat`, `structura`, `limu`
- `BENCH_JSON`: write raw results (avg, p50, p99, min, max, sample count) to this file

### How scenarios are measured

- Each scenario runs with `freeze: false` and `freeze: true`. With `freeze: true` the initial state is deep-frozen before timing starts, the same as state that earlier Immer or Mutative calls produced. Auto-freeze is turned on for every library in that case, including Mutative.
- Initial states are built once and cached, outside the timed region.
- The default scenarios use a 100-item array. `10k-*` scenarios use a 10,000-item array: toggle one field, update via `find`, push one item, remove one item.
- `rtkq-response-1k` and `rtkq-response-10k` store a newly built API response (1,000 or 10,000 small objects) in the state. The response is built inside the timed function, so every run hands the library new unfrozen data to walk and, with `freeze: true`, deep-freeze. The build cost (~20µs per 1k items) is included for every version.
- `*-reuse`, `mixed-sequence`, `rtkq-sequence` and `10k-chain10-*` feed each result into the next call, so later steps start from state the library itself produced.

### Redux Toolkit scenarios

`yarn benchmark-rtk` runs a separate script, `rtk-benchmarks.mjs`, with scenarios shaped like everyday Redux Toolkit code. It compares Immer versions only (`immer11`, `immer11AM`, `immer10Perf`, `immer10PerfAM`) and honors `BENCH_FILTER` and `BENCH_VERSIONS`.

- `entity-*` and `sorted-entity-*`: `createEntityAdapter` operations on a normalized `{ids, entities}` state with 1,000 entities. The adapter code follows RTK's unsorted and sorted adapters.
- `slice-sequence`: ten chained small reducer updates on a todo-app state (field toggles, `find` plus assignment, push, splice).
- `rtkq-query-lifecycle`: pending and fulfilled updates of an RTK Query cache entry, storing a 1,000-item payload.
- `rtkq-updateQueryData` and `rtkq-updateQueryData-push`: `produceWithPatches` over cached data, then `applyPatches` with the patches and the inverse patches.

Before timing, the script runs `produce` and `current` over several object shapes. That makes V8's object copy sites megamorphic, as they are in a real app; without it the copies are much faster than in practice and the results mislead.

### Object copy microbenchmarks

`yarn benchmark-copy` runs `copy-benchmarks.mjs`, which times object spread against `Object.assign({}, base)`, the two ways `shallowCopy` copies a plain object. It doesn't import Immer, so it needs no build, and it runs under Bun as well (`bun copy-benchmarks.mjs`) to compare JavaScriptCore with V8. Cases cover integer, string id, GUID, named and mixed keys at 4 to 10,000 keys, for new, frozen and repeatedly copied frozen sources. `COPY_FILTER` takes a regex matched against names like `int|1000|chain`. It uses the same kind of polymorphic warmup as the Redux Toolkit scenarios.

### Analyzing CPU Profiles

After running `yarn profile`, you'll get a `.cpuprofile` file. To analyze it:

```bash
# Analyze the most recent profile
yarn analyze-profile your-profile.cpuprofile
```

## What's Included

- **immutability-benchmarks.mjs**: Main benchmark script comparing different Immer versions
- **rtk-benchmarks.mjs**: Redux Toolkit-style scenarios (entity adapter, slice reducers, RTK Query)
- **copy-benchmarks.mjs**: Spread vs `Object.assign` object copy microbenchmarks
- **read-cpuprofile.js**: Advanced CPU profile analyzer with sourcemap support
- **rolldown.config.js**: Bundler configuration that eliminates `process.env` overhead

## Benchmark Versions

The benchmarks compare:

- **immer5-10**: Historical Immer versions
- **immer11** / **immer11AM**: Latest published Immer 11, without and with `enableArrayMethods()`
- **immer10Perf** / **immer10PerfAM**: Local build (references `../dist`), without and with `enableArrayMethods()`. The AM variants are bundled as separate module instances so enabling the plugin does not affect the other variant.
- **mutative**: Mutative 2.x, with `enableAutoFreeze` matching the scenario's freeze setting
- **vanilla**: Pure JavaScript implementations for baseline comparison

## Key Features

- **Sourcemap support**: CPU profile analysis includes original function names
- **Version-aware analysis**: Breaks down performance by Immer version
- **Production bundling**: Uses Rolldown to eliminate development overhead
