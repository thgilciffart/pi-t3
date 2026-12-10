# Publish pi-t3

The npm package is `@thgilciffart/pi-t3`. Releases are automated with Release Please and npm trusted publishing.

## Publish an update

1. Push to `main` with Conventional Commit messages. `fix:` makes a patch release, `feat:` a minor release, and `!` a breaking change. Before 1.0, breaking changes bump the minor version.
2. Review the release PR that Release Please opens or updates. It changes `package.json`, `CHANGELOG.md`, and `.release-please-manifest.json`.
3. Merge the release PR. The `publish.yml` workflow creates the version tag and GitHub release, checks out the tag, and publishes to npm. The publish hook runs type checking and the Bun tests first.
4. Check the published version:

   ```sh
   npm view @thgilciffart/pi-t3 version
   ```

Pi shows the new `CHANGELOG.md` entries under "Extension Updates" after users update.

## Trusted publishing

npm trusted publishing has these settings:

- Organization or user: `thgilciffart`
- Repository: `pi-t3`
- Workflow filename: `publish.yml`
- Environment: none
- Allow `npm publish`: enabled

No npm token is stored in GitHub. Repository Actions settings must allow GitHub Actions to create pull requests so Release Please can open release PRs.

npm only accepts a trusted publisher for a package that already exists, so the first version was published by hand. To recreate the configuration:

```sh
npm trust github --repo thgilciffart/pi-t3 --file publish.yml --allow-publish
```

## Retry a failed publication

Rerun the failed publish job, or run `publish.yml` manually against the release tag. The job skips versions that are already on npm. Published npm versions are immutable, so ship further changes through a new release PR.

## Validate locally

```sh
bun install --frozen-lockfile
bun run check
bun test
npm publish --dry-run
```

## Pi package gallery

The `pi-package` keyword lists the package in the [Pi package gallery](https://pi.dev/packages) once npm indexes a release. The gallery only reads npm, so GitHub releases alone do not list the package. Optional `pi.image` and `pi.video` fields in `package.json` add a preview.
