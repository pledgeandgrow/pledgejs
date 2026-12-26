# Rebuild a build and compare it

A reproducible build is only worth something if someone other than the
author checks it. This page is for that person: a customer's security team,
an auditor, or anyone who wants to confirm that what is deployed is what
the source produces.

There are two things you can check.

## 1. A deployed app matches its source

You need the app's source at the deployed commit and a copy of the deployed
build output (the `.pledge/` directory).

```bash
git clone <the app repository> app && cd app
git checkout <deployed commit>
pnpm install --frozen-lockfile
npx pledge verify --dist /path/to/deployed/.pledge
```

`pledge verify` rebuilds the app in the checkout, with the same
`SOURCE_DATE_EPOCH` (the commit's date), and compares the two trees byte for
byte. Exit code 0 means identical, 1 lists every file that differs, 2 means
it could not check.

What makes this work: pledgepack's output does not depend on the machine.
There are no absolute paths, timestamps come from `SOURCE_DATE_EPOCH`, and
file order is fixed. You must use the same pledgepack version and the same
lockfile as the original build.

When the build was signed (`PLEDGE_DIST_SIGN_KEY`), check the signature too. It proves who built it,
which a rebuild does not:

```bash
PLEDGE_DIST_TRUSTED_KEYS=<the publisher's public key> npx pledgepack verify-dist /path/to/deployed/.pledge
```

## 2. A published pledgepack binary matches its source

The archive on GitHub Releases (`pledge-<target>.tar.gz`, `.zip` for Windows)
comes with a SHA-256 checksum, a Sigstore signature and SLSA provenance, and
each release has a CycloneDX SBOM. To check that it was built from the tagged
source, rebuild it:

```bash
git clone https://github.com/pledgeandgrow/pledgepack && cd pledgepack
git checkout v<version>
zig build -Doptimize=ReleaseFast
cargo build --release --locked -p pledgepack-cli
sha256sum target/release/pledge
```

The `.sha256` file of the release is the checksum of the archive, not of the
binary. Check the archive with it, unpack it, and compare the `sha256sum` of the
`pledge` inside with yours (`pledge.exe` on Windows). Use the Rust version in
`rust-toolchain.toml` and the Zig version in `toolchain/zig.sha256`.

**This second check is not yet known to pass.** Nobody outside the project
has reported a matching rebuild of a release binary, and release binaries
are built in CI for a named target (Linux ARM64 is cross-compiled), which a
local build may not reproduce exactly. If
you try it, please tell us the result either way: open an issue on the
pledgepack repository with your platform, toolchain versions and both
checksums. A mismatch you can reproduce is a bug we want.

## What neither check tells you

- That the source is safe. A faithful build of bad code is still bad code.
  For that, read `pledge audit` (every escape hatch) and `pledge privacy`
  (what is stored and who is contacted).
- That the server runs the build you checked. Start it with
  `pledge start --verify`, which refuses to serve when the output differs
  from its integrity record.
