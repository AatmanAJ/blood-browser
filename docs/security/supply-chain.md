# Supply-chain and release security

This repository treats pull requests and release publication as separate trust
boundaries. Repository files define the workflow safeguards below; repository
settings must enforce the protected-branch and environment controls in
[the setup guide](setup.md).

## Pull requests

* Every pull request must have an approval from a reviewer other than its
  author. All ordinary paths are owned by the verified human maintainers
  `@rocketman-w`, `@YahiaBakour`, and `@contextualbeer`; security paths use
  last-matching rules that designate `@YahiaBakour` and `@contextualbeer`.
  GitHub must enforce that the approving reviewer is not the PR author. GitHub branch protection must require that
  approval and dismiss it when new commits are pushed.
* `CODEOWNERS` assigns sensitive paths to that verified owner. Branch
  protection must require Code Owner review so changes in those paths cannot
  merge without that review.
* `PR tests`, `CI / metadata`, `CI / web`, and all CodeQL analysis checks must
  pass for the tested commit (or merge queue commit). Require the check names
  shown by GitHub after enabling the workflows rather than guessing variants.
* Workflows that execute pull-request code use `pull_request`, read-only
  defaults, `persist-credentials: false`, and no `pull_request_target`.
  External PRs use GitHub-hosted runners; the `jog-access` gate only selects
  the private runner for collaborators whose permission is verified by GitHub.
  Do not attach repository, environment, cloud, package, signing, or deploy
  secrets to PR jobs.

## Sensitive-path inventory

| Area | Paths | Why it is sensitive |
| --- | --- | --- |
| CI and policy | `.github/**`, `CODEOWNERS`, `package.lock` | Workflow privileges, runners, dependencies, and review policy. |
| Release and signing | `packaging/release.sh`, `packaging/check-release.sh`, `packaging/version.mjs`, `packaging/publish.test.mjs`, `packaging/npm/publish.mjs`, `packaging/npm/pack.mjs`, `packaging/mcp/**` | Version selection, artifact assembly, integrity checks, npm/OIDC, and registry publication. |
| Credential/session/network | `install.sh`, `install.ps1`, `compose.yaml`, `Dockerfile`, `packaging/docker/**`, `apps/web/**` | Downloads, package installation, containers, web/session-facing behavior, and network endpoints. |
| IPC, sandbox, browser and updates | `src/**`, `workspace.blood`, `pkg/**`, `tests/**`, `packaging/*.service`, `packaging/windows/**`, `packaging/glibc/**` | Browser execution boundary, IPC/WebDriver/CDP behavior, sandbox/runtime packaging, platform launchers, and updater/install behavior. |
| Dependencies | `package.lock`, `apps/web/package-lock.json`, `apps/web/package.json`, `workspace.blood`, `pkg/**` | Resolved dependency and compiler/package inputs. |

`CODEOWNERS` is intentionally explicit rather than using unverified or
placeholder reviewers. If another maintainer becomes eligible, add that real
GitHub account in a reviewed change and update the remote rules accordingly.

## Releases

The release workflow publishes only from `main`, serializes publications, and
uses a protected `release` environment before the GitHub release is created.
The workflow verifies release artifacts with SHA-256 before packaging, validates
the resulting package hashes, and uses npm trusted publishing (OIDC) rather
than an npm token. Docker uses GitHub's package token only after the release
exists; the MCP registry uses OIDC.

A release is not considered signed merely because checksums exist. Configure
GitHub artifact attestations/provenance and a release signing key or Sigstore
keyless signing in the protected release job before claiming signed releases.
Consumers should verify the published checksum and provenance/signature against
the release tag and commit.
