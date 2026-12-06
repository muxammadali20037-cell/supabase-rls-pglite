# Contributing

Thanks for helping! Bug reports and pull requests are both welcome.

## Most useful contributions

- **Migrations that fail to apply.** Open an issue with the smallest `.sql` that reproduces it and the error printed. Supabase features that are missing from the stubs (`src/stubs.js`) are usually easy to add.
- **Extensions.** If PGlite gains a new extension, add it to `PGLITE_CONTRIB` in `src/extensions.js`.
- **Docs and examples** for Vitest, Jest, monorepos and CI providers.

## Development

```sh
git clone https://github.com/muxammadali20037-cell/supabase-rls-pglite
cd supabase-rls-pglite
npm install
npm test
```

Tests use `node:test` and the fixtures in `test/fixtures`. Every change should come with a test.

## Pull requests

1. Fork and create a branch.
2. Keep the change focused; one fix or feature per PR.
3. Run `npm test`.
4. Add a line to `CHANGELOG.md` under an "Unreleased" heading.

Be kind in issues and reviews.

## Releasing (maintainers)

1. Bump `version` in `package.json` and move "Unreleased" notes in `CHANGELOG.md` under the new version.
2. Create a GitHub release tagged `vX.Y.Z`. The `Publish to npm` workflow runs the tests and publishes with provenance. It needs an npm automation token saved as the `NPM_TOKEN` repository secret.
