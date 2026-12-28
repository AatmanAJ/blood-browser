# Supply-chain security

All three verified maintainers—`@YahiaBakour`, `@contextualbeer`, and
`@rocketman-w`—can approve ordinary PRs, sensitive PRs, and releases;
independent review is still required. GitHub enforces fresh independent approval
and Code Owner review on `main`. Fork PR workflows use `pull_request`, read-only
default permissions, no secrets, and GitHub-hosted runners; private runners are
selected only after the repository-side collaborator check.

Once this branch is merged, the protected `release` environment gates the
release job. The job keylessly attests and verifies each release asset and npm
tarball before publishing. Docker verifies release inputs and attests the image
digest **after** it is pushed to the registry. GitHub protects `v*` tags from
updates and deletion.

The active GitHub settings and resulting attestations were not verified live
from this checkout. To verify a downloaded binary, use a GitHub CLI authenticated
for public reads, for example:

```sh
gh attestation verify ./blood-browser-linux-x64.gz \
  --repo context-dot-dev/blood-browser \
  --signer-workflow context-dot-dev/blood-browser/.github/workflows/publish.yml \
  --source-ref refs/heads/main --deny-self-hosted-runners
```

Docker pushes only a unique staging tag before provenance verification; public
version and `latest` tags are promoted from the verified immutable digest after
successful attestation.
