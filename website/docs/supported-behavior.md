---
id: supported-behavior
title: What Immer supports
---

Immer updates immutable trees of plain data. It supports the ways most apps read and change that data. It does not try to match every detail of the JavaScript language, because every extra case adds code and time for everyone who uses Immer.

## What you can rely on

For supported data and ordinary updates:

- **Your original data is not changed.** Changes to a draft never reach the base state. (Auto-freezing may freeze it. See [Auto freezing](/freezing).)
- **The result matches your recipe.** It contains the changes you made, and no drafts.
- **Unchanged parts keep their reference.** A recipe that changes nothing returns the original object. A recipe that changes a value and then changes it back may return a new object.
- **Patches replay correctly.** Applying them to an equal base gives a structurally equal result. They may not be the smallest possible set, and object identity is not preserved.

If one of these fails, that is a bug. Please report it.

## Supported data

| Feature | Status | Notes |
| --- | --- | --- |
| Plain objects, including `Object.create(null)` | Supported |  |
| Arrays without holes | Supported | Change them by index, `length`, or the standard mutating methods |
| `Map` and `Set` | Supported | Call `enableMapSet()` first. Use primitive `Map` keys. Keys are never drafted |
| Classes marked with `[immerable]` | Supported | Getters, setters and methods on the prototype work. See [Classes](/complex-objects) |
| Frozen input | Supported |  |
| `Date`, functions, DOM nodes, typed arrays, unmarked classes | Supported as values | Store or replace them. Changing one in place changes the original |
| Symbol keys | Best effort | Values under symbol keys are not auto-frozen |
| Own getters on an object | Best effort | Read once and copied as a plain value. They should not have side effects |
| Non-enumerable properties | Best effort | Dropped from plain objects unless you use `setUseStrictShallowCopy(true)` |
| The same object in several places | Best effort | Once edited, each place can become a separate object |
| Circular references | Not supported | Store an id instead of a reference |
| Objects as `Map` keys | Not supported | Use primitive keys, such as an id. Patches for changes inside these entries may not replay |
| Arrays with holes | Not supported | Holes may become `undefined`. Use a `Map`, or store `undefined` or `null` |
| Extra properties on arrays | Not supported | They are dropped |
| Subclasses of `Array`, `Map` or `Set` | Not supported |  |
| Private `#fields` | Not supported | They are not copied |
| `Object.defineProperty` on a draft | Not supported | Throws |
| Changing data inside a `find`, `filter` or `sort` callback | Not supported | Make the change after the call |

"Best effort" means it works in common cases today, but we may not fix every problem with it. "Not supported" means the result is undefined and can change in any release, including a patch release. Some of these cases happen to work today. Please don't depend on that.

## How we decide what to fix

1. **Broken guarantees come first.** Changed base data, a lost update, a leaked draft or a patch that does not replay is a bug when it happens with supported data.
2. **A difference from plain JavaScript is not a bug by itself.** It has to cause a problem in ordinary code.
3. **Real use decides unusual cases.** We look for the app code that ran into the problem. A script, fuzzer or AI review that found a possible problem does not show that.
4. **Everyone pays for a fix.** We weigh bundle size and speed for all users against how many people the fix helps. Fixes inside an optional plugin have a lower bar than fixes in the core.
5. **Unsupported behavior can change.** When we know a change affects it, we say so in the release notes.
6. **Security reports need a realistic attack.** Untrusted patches are in scope. A recipe that harms its own program is not.

If something you need is marked "best effort" or "not supported", open an issue that shows the code from your app and what you tried instead.
