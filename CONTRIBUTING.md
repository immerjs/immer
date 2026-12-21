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

This label means the fix is probably correct, but we don't know of anyone who needs it. To move it forward, comment with the code from your app that hits the problem. A made-up example is not enough. We may close labeled items that nobody has picked up. They can be reopened.

## AI-assisted contributions

You may use AI tools. Tell us if one found the problem or wrote the change, check the result yourself, and answer review questions in your own words. "A tool found this" is useful to know, but it does not show that anyone is affected.

## Security

Report security problems as described in [SECURITY.md](./SECURITY.md). Include who controls the input and what they gain.
