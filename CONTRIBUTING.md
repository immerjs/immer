# Contributing to Immer

Bug reports and fixes are welcome. Please read [What Immer supports](https://immerjs.github.io/immer/supported-behavior) first. It decides most questions about which fixes we accept.

## Before you open an issue or PR

Answer these in order:

1. **Does it use only supported data and ordinary updates?** If not, we need app code that hit the problem before we consider it.
2. **Does it break a guarantee?** That means changed base data, a wrong result, a leaked draft, lost structural sharing, or patches that do not replay. If so, please send it.
3. **Is it only a difference from plain JavaScript?** We usually decline these, even when the fix is small and correct.

Please search open issues and PRs too. Several edge cases already have one.

## What a fix needs

- A test that fails without the fix and uses supported data. Please don't add tests for unsupported behavior, because they turn it into a promise.
- The change in bundle size, from `yarn test:size` before and after.
- Benchmark results if it touches drafting, copying, finalizing or freezing.

## The `can-merge-if-someone-actually-cares` label

This label means the fix is probably correct, but we don't know of anyone who needs it. To move it forward, comment with the code from your app that hits the problem. A made-up example is not enough. We may close an item if nobody has shown a real use for it within 6 months of getting the label. It can be reopened if someone does later.

## Problems found by AI tools

You may use AI tools to write code, and you don't need to tell us. But if you asked a tool to look for bugs in Immer and it found this one, please say so. That tells us the report did not start with an affected app.

## Security

Report security problems as described in [SECURITY.md](./SECURITY.md). Include who controls the input and what they gain.
