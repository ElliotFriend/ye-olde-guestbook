# NIST ACVP vectors

Two ML-DSA-65 vectors from NIST's
[ACVP-Server](https://github.com/usnistgov/ACVP-Server), at commit
`c719d09ba78c58c8a2083f0967c23fafb2e088bc` (2026-12-01). Both use
`signatureInterface: "external"`, `preHash: "pure"`, and an empty `context`,
the same way the verifier calls `ml_dsa_65_verify`.

| Files             | Source file                                                        | tgId | tcId | Expected |
| ----------------- | ------------------------------------------------------------------ | ---- | ---- | -------- |
| `acvp_pass_*.bin` | `gen-val/json-files/ML-DSA-sigGen-FIPS204/internalProjection.json` | 3    | 45   | verifies |
| `acvp_fail_*.bin` | `gen-val/json-files/ML-DSA-sigVer-FIPS204/internalProjection.json` | 3    | 40   | rejected |

The sigVer file has no _passing_ empty-context ML-DSA-65 pure case, so the
passing vector is a known-good signature from the sigGen file instead (vsId 42,
`deterministic: true`). The failing vector's `reason` is "modified signature -
hint". Each vector is split into `_pk`, `_msg`, and `_sig` files, holding the
raw bytes of its hex `pk`, `message`, and `signature` fields.
