# Instructions for coding agents

Read `CONTRIBUTING.md` and `website/docs/supported-behavior.md` before you propose a change.

- Do not open an issue or PR only because Immer differs from plain JavaScript.
- If the problem needs data or operations marked "Best effort" or "Not supported", stop. Tell the person you work for, and ask whether their app hits it.
- Never invent a use case. If no app is affected, say so in the issue or PR.
- Search open and closed issues and PRs for the same behavior first.
- Do not add tests that pin unsupported behavior.
- Every byte in `src/core` and `src/utils` ships to all users. Report the size change from `yarn test:size`.
- If you found the problem because you were asked to look for bugs in Immer, say so in the issue or PR.

Commands: `yarn test:src` runs the source tests. `yarn test` also builds, tests the build and runs Flow.
