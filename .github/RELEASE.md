# Making a new release of whybook-groundwork

The ["Publish" workflow](workflows/publish.yml) uploads the package to PyPI when you publish a GitHub release.

## Making a release

1. Set the new version, e.g. 0.1.1, in `package.json`, by hand or with `hatch version <version>` (after `pip install hatch`). `pyproject.toml` reads the version from `package.json`. In `CHANGELOG.md`, replace "Unreleased" with the version. Commit the changes and push them to `main`.
2. For a dry run, start the "Publish" workflow on `main` from the Actions tab. It builds and checks the files, but does not upload them.
3. Create the release on GitHub: Releases > Draft a new release, type the tag `v<version>`, e.g. `v0.1.1`, keep `main` as the target, paste this version's section of `CHANGELOG.md`, then click "Publish release".
4. Wait for the "Publish" workflow to finish. It builds and checks the files, uploads them to PyPI and attaches them to the release.
5. Check that the wheel and the sdist are on [PyPI](https://pypi.org/project/whybook-groundwork/#files), each with an attestation.

If a job fails for a reason outside the code, such as a network error, click "Re-run failed jobs" on the run page. If the build or a check fails, fix the cause on `main`, delete the release and its tag with `gh release delete v<version> --cleanup-tag`, and create the release again. Once a file is on PyPI, you cannot replace it, so release the fix as a new version.

## Manual release

To release without the workflow, build from a clean checkout, because hatch also packs uncommitted and untracked files into the sdist. Files uploaded this way have no attestation.

```bash
pip install --group release
jlpm clean:all
git clean -dfX
python -m build
twine upload dist/*
```

## Publishing to conda-forge

If the package is not on conda-forge yet, see https://conda-forge.org/docs/maintainer/adding_pkgs.html to add it.

Otherwise, a bot picks up each new version on PyPI and opens a pull request on the feedstock repository.
