# Security controls

## Active GitHub controls

`main` requires fresh independent approval and Code Owner review. Fork PRs use
read-only defaults and have no secrets. `v*` tags are protected from updates and
deletion. The `release` environment is configured for protected `main`; once
this workflow change is merged it gates release publication.

## Repository controls awaiting merge

The release workflow verifies checksums, creates keyless attestations for each
release file and npm tarball, and fails closed on verification before publishing.
The Docker workflow verifies automatic-release inputs and attests the pushed
image digest after registry publication. CI runs regression coverage for the
per-file verification script.

## Verify after merge

Run a protected-main release drill and verify a downloaded artifact with:

```sh
gh attestation verify FILE --repo context-dot-dev/blood-browser \
  --signer-workflow context-dot-dev/blood-browser/.github/workflows/publish.yml \
  --source-ref refs/heads/main --deny-self-hosted-runners
```

This checkout did not verify GitHub settings, environment behavior, registry
provenance, or publication live.

Docker publication first pushes a unique staging tag, verifies its digest
attestation, and only then promotes public version and `latest` tags.
