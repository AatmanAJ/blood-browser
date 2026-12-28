# GitHub security setup and verification

This file is a handoff for repository administrators. These controls cannot be
enforced from a checkout. Apply them to `context-dot-dev/blood-browser` after
confirming who has repository administration and release authority.

## Required branch and PR controls

Protect `main` (or create a ruleset covering it):

1. Require a pull request before merging, with **one approving review** and
   **require approval of the most recent push**. Enable **dismiss stale
   approvals when new commits are pushed** and require conversation resolution.
2. Require review from Code Owners. Verified human maintainers from repository metadata are `@rocketman-w`,
   `@YahiaBakour`, and `@contextualbeer`. The default `*` rule names all
   three; designated security-path rules name the two administrators. Do not
   add placeholders or unverified accounts.
3. Require the current PR test, CI, and CodeQL checks, and require them to be
   up to date before merging. Include merge-queue checks if merge queue is
   enabled. Select the exact check names GitHub records after first runs.
4. Restrict direct pushes, force pushes, branch deletion, and bypasses. Keep
   administrators subject to the rule unless there is a documented emergency
   process. Require signed commits if the organization can support it.
5. Require approval and checks for GitHub Actions workflow changes through the
   `CODEOWNERS` rule. Set Actions policy to allow only GitHub-owned and
   explicitly approved actions, preferably pinned to full commit SHAs.

## CI isolation

* Keep fork PR workflows on GitHub-hosted ephemeral runners. Do not expose
  secrets, environments, self-hosted/private runners, write tokens, caches
  containing secrets, or `pull_request_target` to code from forks.
* Configure repository default workflow permissions as **Read repository
  contents** and do not allow Actions to create or approve pull requests.
* Treat the `jog-*` runners as privileged infrastructure: restrict their use
  to trusted collaborators as the workflow does, rotate/segregate runner
  credentials, and ensure the runners are ephemeral and have no persistent
  workspace, Docker state, or cloud credentials between jobs.
* Review third-party actions periodically. Pin all action references to commit
  SHAs before making workflow changes a required security boundary.

## Protected publishing

1. Create a GitHub environment named **`release`** (the workflow now requests
   this environment; it is distinct from the existing `npm` environment). Require explicit approval
   from verified release maintainers; prohibit self-review, restrict deployment
   branches to protected `main`, and keep environment secrets empty unless
   strictly required.
2. This repository's npm publication uses trusted publishing/OIDC. In npm,
   configure the package's trusted publisher to this repository/workflow and
   avoid long-lived `NPM_TOKEN` secrets.
3. Restrict GitHub Packages publishing to the release workflow identity. Keep
   its token scoped to `packages: write` only for the Docker job.
4. The workflow keylessly attests and verifies the exact release artifacts and npm tarballs before publication. Continue to verify provenance in a clean consumer test; publication fails when verification fails. Do not put signing
   keys in repository or organization-wide PR-accessible secrets.
5. Protect tags matching `v*` from non-release maintainers and prevent mutable
   release assets. Document an emergency revoke/rollback procedure.

## Verification drill

After configuration, open a fork PR that changes a protected path. Confirm it
cannot use a `jog-*` runner, cannot read a secret, cannot publish, requires a
Code Owner plus independent approval, and loses approvals after a new commit.
Then use a protected-main dry run to confirm the `release` environment pauses
before release creation and that an unauthorized actor cannot approve it.
Finally, verify a test release's checksum and provenance/signature from a clean
machine before permitting production releases.

## Current limitations and decisions needed

* The verified administrative owners are `@YahiaBakour` and
  `@contextualbeer`; configure them (or separately confirmed release
  maintainers) as independent reviewers and release approvers. A person cannot
  provide independent approval for their own PR.
* GitHub branch protection/rulesets, environment reviewers, runner
  administration, npm trusted-publisher settings, tag protection, and signing
  identity are remote controls and need administrator action.
* Release and npm artifacts are keylessly attested and verified fail-closed in the publish workflow before publication. The active main ruleset requires Code Owners and independent fresh approval; the active release environment is main-only, prevents self-review, has no admin bypass, and requires either administrator. Tag updates and deletion for `v*` are protected.
