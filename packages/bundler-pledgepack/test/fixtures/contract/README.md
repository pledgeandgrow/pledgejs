# Contract golden files

Examples matching `CONTRACT.md` v2 (§3 build policy, §4 diagnostics, §5
route manifest v2). pledgejs copies them to
`packages/bundler-pledgepack/test/fixtures/contract/` and validates its
parsers against them (CONTRACT §9).

pledgepack's own tests parse each file with the production types:

- `build-policy.json` — `policy::tests::contract_golden_policy_parses`
- `diagnostics.json` — `policy::tests::contract_golden_diagnostics_round_trip`
- `manifest-v2.json` — `manifest_v2::tests::contract_golden_manifest_v2_matches_types`
  (adapter-pledgestack)

Do not edit these files without a matching CONTRACT.md change.
