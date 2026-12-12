# MENRO Backend Dependency Security Review

**Review date:** 2026-12-13
**Scope:** backend lockfile and its full and production-only `npm audit` results
**State:** no production configuration or records changed

## Audit counts

Before the compatible lockfile remediation, the two repositories reported 13 dependency advisory entries: 3 Critical, 3 High, and 7 Moderate. After remediation, the frontend reports 0 vulnerabilities. The backend reports 6 Moderate, 0 High, and 0 Critical in both the complete and production-only audits. The remaining package entries are cascading paths, not 6 independent root flaws.

`npm audit fix --dry-run` proposed no non-breaking updates for the Firebase/Google Cloud dependency chain. The development-only nodemon path was separately addressed by pinning nodemon 3.1.11, which resolves minimatch 3.1.5; that same-major pin clears the development advisory without an override. No `--force` or dependency override was applied.

## Remaining Moderate entries

All current versions below are from the backend lockfile after the Critical/High remediation. The CVEs and GHSAs are the root glob/minimatch advisories inherited by the package paths shown.

| Package and installed version | Dependency scope and complete path | Advisory and affected / fixed versions | Application reachability, impact, and decision |
|---|---|---|---|
| `gaxios` 7.1.3 | Production, transitive: `firebase-admin@14.5.0` → `@google-cloud/firestore@9.3.1` → `@google-cloud/firestore-api@0.2.0` → `google-gax@5.0.8` → `google-auth-library@10.5.0` → `gcp-metadata@8.1.4` → `gaxios@7.1.3` → `rimraf@5.0.10` → `glob@10.5.0` → `minimatch@9.0.9`. | npm reports the 7.1.3 path because of its vulnerable rimraf dependency; there is no separate gaxios CVE. gaxios 7.3.1 removes rimraf, but `gcp-metadata@8.1.4` pins 7.1.3 exactly. | Firebase Admin/Google client packages are used by the backend, but MENRO code does not call gaxios cleanup or pass user-controlled glob patterns. The remaining path requires use of downstream matching/deletion functionality. No compatible update to this exact-pinned path was available; retained with its inherited root advisories. |
| `gcp-metadata` 8.1.4 | Production, transitive: same Firebase/Firestore path as above through `google-auth-library@10.5.0` → `gcp-metadata@8.1.4` → `gaxios@7.1.3` → `rimraf@5.0.10` → `glob@10.5.0` → `minimatch@9.0.9`. | npm reports 8.1.3–8.1.4, inherited through gaxios → rimraf; no separate gcp-metadata CVE. The installed 8.x release pins gaxios 7.1.3; no patched 8.x parent release was available in the installed range. | This metadata client is part of the Google authentication dependency tree. MENRO does not expose glob patterns to it. A fix requires an upstream parent update; a forced major or override was not justified. Retained. |
| `google-gax` 5.0.8 | Production, transitive: `firebase-admin@14.5.0` → `@google-cloud/firestore@9.3.1` → `@google-cloud/firestore-api@0.2.0` → `google-gax@5.0.8` → `rimraf@5.0.10` → `glob@10.5.0` → `minimatch@9.0.9`. | npm reports 5.0.5–5.0.8, inherited from rimraf → glob; no separate google-gax CVE. 5.0.8 is the latest installed 5.x line; the next parent change would need to change the SDK dependency chain. | MENRO uses Google Firestore clients but does not call glob matching or rimraf cleanup in application code. A suitable parent release would need to change the Google SDK dependency chain; forcing a new major was not justified. Retained. |
| `rimraf` 5.0.10 | Production, transitive from both `gaxios@7.1.3` and `google-gax@5.0.8`; each path continues `rimraf` → `glob@10.5.0` → `minimatch@9.0.9`. | npm reports 4.2.0–6.1.1 through glob. Rimraf 6.1.2 is the next fixed Rimraf line, but it is outside the parents’ `^5.0.1` range and uses glob 13; that does not resolve the separate absolute-ignore advisory. | No application call to rimraf was found. Upgrading/overriding to Rimraf 6 would cross a major boundary and would not alone clear the full glob chain. Retained pending upstream-compatible parent updates. |
| `glob` 10.5.0 | Production, transitive through the rimraf paths above. | GHSA-3g3m-2fjr-6pw4 / CVE-2026-118773: affected `>=9.0.0 <13.0.7`; fixed at 13.0.7 or 14.0.2. GHSA-c6wh-w8c3-cv3g / CVE-2026-144291: affected through 14.0.5; the later upstream follow-up reports the bundled fix incomplete in 14.0.6–14.0.7, with 14.0.8 or 15.0.1 fixing that follow-up. | These flaws concern continued filesystem work after abort and an absolute ignore pattern being bypassed when a root path contains braces. No app code imports glob or supplies request-derived glob patterns. A combined fixed release is outside glob’s installed 10.x dependency range; moving the transitive graph to glob 14/15 would be a major override. Retained. |
| `minimatch` 9.0.9 | Production, transitive: `firebase-admin@14.5.0` → Firestore/Google client chain → `rimraf@5.0.10` → `glob@10.5.0` → minimatch 9.0.9. | GHSA-g3hv-75wg-m249 / CVE-2026-118764: affected `>=7.0.0 <11.0.1`, fixed in 11.0.1. GHSA-c859-jr93-m5j4 / CVE-2026-140006: affected `>=7.4.0 <=11.0.7`, fixed in 11.0.8. Thus the combined fixed line is `>=11.0.8`. | The first issue can amplify attacker-controlled patterns into CPU/memory work; the second can make escaped patterns match unexpectedly. MENRO does not use minimatch directly or accept patterns over its APIs. The installed parent range stops below the patched major; a major override would be a compatibility risk. Retained. |

### Root advisory detail

- `glob@10.5.0` is affected by the abort-cancellation and absolute-ignore advisories. The latter matters when callers rely on glob’s `ignore` option for files beneath brace-containing roots. MENRO application code does not use that API.
- `minimatch@9.0.9` is affected by pattern amplification and escaping behavior. The patched combined version begins at 11.0.8; that is a major version jump for the production parent. The previous nodemon development path was removed by the 3.1.11 pin and now resolves minimatch 3.1.5, outside these advisory ranges.
- The reported `gaxios`, `gcp-metadata`, `google-gax`, and `rimraf` entries inherit those filesystem utility advisories; they are not additional distinct CVEs.

Upstream references: [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4), [GHSA-c6wh-w8c3-cv3g](https://github.com/advisories/GHSA-c6wh-w8c3-cv3g), [glob follow-up GHSA-hp5p-9wvv-f553](https://github.com/advisories/GHSA-hp5p-9wvv-f553), [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249), and [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4).

## Security checks and regression state

- `npm audit`: frontend 0; backend 6 Moderate, 0 High, 0 Critical.
- `npm audit --omit=dev`: backend 6 Moderate, 0 High, 0 Critical.
- Semgrep `p/security-audit`: frontend 0 product findings; backend 0 findings in product source. A separate SHA-1 warning occurred only in an untracked local evidence helper.
- Semgrep `p/secrets`: frontend 0 findings. The backend match at `src/services/nonproductionStorageAcceptance.service.js:46` is a PEM-header validation string, not a key; a duplicate was in an untracked local audit copy.
- Backend regression suite: 1,313 passed. Targeted auth, CORS, upload, and report tests: 34 passed. Frontend lint, build, and 11 integration-environment safety tests passed.
- The Playwright suite is guarded for the isolated `demo-menro-phase2` Firebase emulator, which was not running; it was not pointed at production.

## Production verification limitations

Production Firestore Rules and Identity Toolkit configuration reads returned HTTP 403 to the available local Google Cloud identity. The Firebase CLI does not provide a read-only rules-source command in this installation. The Render connector has no selected workspace; the Vercel connector returned 403 for the project scope, and the desktop browser bridge could not access Chrome tabs. Consequently, Firebase Auth settings, active Firestore/Storage Rules, Render/Vercel environment settings, live deployments, and the current Codacy dashboard could not be independently verified in this pass. No production settings were changed.
