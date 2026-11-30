# Contributing

Before opening a change, run `npm test` and `npm run check`. Every canonical schema transformation must include fixture tests for both successful migration and a guarded refusal for unsupported data, plus dry-run, rollback and dirty-file preservation. Keep normal task loops lean; do not add mandatory heavy test suites for trivial UI changes.

For new registry adapters, add an isolated parser and an explicit writer only where the output mapping is proved safe. Do not silently normalize unknown source schemas. Use SemVer and update `CHANGELOG.md` on behavioral changes.
