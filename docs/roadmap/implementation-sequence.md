# Implementation Sequence

## Sandbox inspection delivery

Agents producer `b5fba6d625e75401022e2c5bbff479a0d7f5fc72` serves the opt-in contract. Castles #21 landed at `e82028aa6fac1038865268e4952c9f3d9bfdb02d` and #32 at `a78a3685eea4e206db5a27b3e9d5a57d96f1f053`. Explicit unknown satisfies OS reporting and independently satisfies architecture reporting when the exact-ID response omits the field. [Acceptance decision](https://github.com/OpenCoven/coven-castles/issues/2#issuecomment-7274525353) [Verification matrix](verification-matrix.md#sandbox-inspection-candidates)

## Current delivery checkpoint

The baseline gate repair shipped in #302. The later dependency regression was repaired in [#319](https://github.com/OpenCoven/coven-agents/pull/319). Scoped owner credentials and inspection shipped in #311, and guarded binding and redacted run evidence shipped in #312. Issues #296, #297, and #298 are complete at the repository contract boundary. Keep the verified merge SHAs in the Castles consumer pins. The contributor setup and Git hook update carries the reviewed changes from #310 and the guide from #305. The account-keyed billing ledger landed in #317 with migrations 0048 and 0049 after runner migration 0047. Issues #225 and #226 are complete at the repository boundary. Production migration remains separately gated. The dependency security update landed through #329. The PostgreSQL upgrade landed through #332. The Daytona major upgrade in #333 rejected the configured API URL. #343 restored SDK 0.234.3 and added containment recovery fixes. Live containment acceptance remains open under #262. [Daytona landing and staging disposition](https://github.com/OpenCoven/coven-agents/issues/262#issuecomment-7395726610)

- #326 is complete through #327 at `410bb088263946e72f12e2b0ced322fd6a48ce54`. Both acceptance rows passed on landed main; Castles #3 owns consumer adoption. [Landed acceptance](https://github.com/OpenCoven/coven-agents/issues/326#issuecomment-7159565113)
- #299 is complete in [#320](https://github.com/OpenCoven/coven-agents/pull/320) at `6d7f257d2793f1091877678e0e2e7c5daecadb30`. Exact-head normal browser qualification passed 35 cases with 16 existing conditional skips after an owned generated-cache reset. Landed acceptance replay passed 276 focused cases and 36 disposable PostgreSQL cases, zero skips. Trusted target installed-version observation remains under #300; no deployment or consumer pin adoption is implied.
- #300 is currently closed. The maintainer selected snapshot verification only, but its retained checkpoint leaves installed-version observation unresolved. The lifecycle owner still needs to expose and qualify the versioned read-only result, including the observed harness version, and verify the exact pin and mismatch refusal. A snapshot build policy is not a measured installed version. [Bootstrap decision](https://github.com/OpenCoven/coven-agents/issues/300#issuecomment-6791981973) · [Castles acceptance](https://github.com/OpenCoven/coven-castles/issues/3)

The web subscriber release still requires candidate-specific evidence. Track tenant and credential isolation in [#47](https://github.com/OpenCoven/coven-agents/issues/47), admission and revocation in [#49](https://github.com/OpenCoven/coven-agents/issues/49), live provider containment in [#262](https://github.com/OpenCoven/coven-agents/issues/262), and paid sales in [#263](https://github.com/OpenCoven/coven-agents/issues/263). The [subscriber rollout checklist](https://github.com/OpenCoven/coven-agents/issues/51) ties these results to one release candidate.

This sequence describes public outcome ordering. Check the delivery issues for task status and acceptance criteria.

## Next actions and owners — 2026-11-25

The starting delivery inventory was 11 open issues and 12 open PRs. The November 25 refresh reported seven open issues and nine open PRs. #320/#299, #330/#328 and #327/#326 have landed acceptance; #300 is also currently closed, with its installed-version limitation still explicit below. The reconciliation draft and concurrent contributions affect PR counts independently. GitHub remains authoritative for current counts, assignments and acceptance. This board records the existing handoff roles; it does not assert operator availability or mutate assignments. Complete independent work when one row is blocked. No issue closes by age, merge alone or a reduced acceptance checklist.

| Order | Issue | Coordination owner | Missing proof and next action | Unblock condition |
| --- | --- | --- | --- | --- |
| Complete | [#299](https://github.com/OpenCoven/coven-agents/issues/299) | BunsDev, delivery maintainer | Landed `6d7f257d2793f1091877678e0e2e7c5daecadb30`; 276 focused and 36 PostgreSQL acceptance cases pass on main with zero skips | Closed with [landed evidence](https://github.com/OpenCoven/coven-agents/issues/299#issuecomment-7118619008); follow installed-version and consumer adoption through their owners |
| Complete | [#326](https://github.com/OpenCoven/coven-agents/issues/326) | PR #327 implementer | Landed `410bb088263946e72f12e2b0ced322fd6a48ce54`; both migrations/suites and exact backfill retained; #325 excluded | Closed with [landed acceptance](https://github.com/OpenCoven/coven-agents/issues/326#issuecomment-7159565113); Castles #3 owns its pin |
| Complete | [#328](https://github.com/OpenCoven/coven-agents/issues/328) | BunsDev, CLI delivery maintainer | Landed `00b2e70c012a65ff040b1bb315a5b92e784f46d0`; required gates, 401 focused source cases and normal browser replay passed | Closed with [landed source acceptance](https://github.com/OpenCoven/coven-agents/issues/328#issuecomment-7159507583); target installation/provisioning remains separate |
| 4 | #322 | Castles #2 steward | Complete on both main branches | [Landed replay](https://github.com/OpenCoven/coven-agents/issues/322#issuecomment-7274616534) |
| 5 | #323 | BunsDev and Castles #2 steward | Explicit unknown accepted for each field | [Acceptance decision](https://github.com/OpenCoven/coven-castles/issues/2#issuecomment-7274525353) |
| Follow-up gap | [#300](https://github.com/OpenCoven/coven-agents/issues/300) | BunsDev, lifecycle-owner coordinator | Issue is closed but installed version remains unverified; assign trusted read-only observation or record explicit acceptance of the limitation, and agree manifest comparison/digest with Castles #3 | Observed exact-bound version, zero writes/lifecycle calls, repeated-read and mismatch/unavailable/foreign refusal evidence |
| 7 | [#51](https://github.com/OpenCoven/coven-agents/issues/51) | BunsDev, release coordinator | Obtain the sanitized production callback rejection stage and endpoint/database/role match status, then verify legitimate OAuth completion/reload and select the candidate/audience/window | Named operator and approved candidate-specific release receipt; no inferred sign-in success from health or initiation |
| 8 | [#262](https://github.com/OpenCoven/coven-agents/issues/262) | Daytona lifecycle operator | Qualify the selected profile's containment, exact credential cleanup, ambiguity/reset behavior and safe subsequent execution | Approved exact-candidate Daytona environment and sanitized provider evidence for cleanup, refusal during uncertainty, and a subsequent execution. [Containment qualification plan](release-readiness.md#daytona-containment-qualification) |
| 9 | [#47](https://github.com/OpenCoven/coven-agents/issues/47) | BunsDev, tenant-isolation coordinator | Run the legitimate two-tenant account/credential/run/event/SSE/deletion refusals on the selected deployment and consume #262's cleanup/egress proof | Same-candidate tenant and credential isolation receipt with supported inbound/outbound posture |
| 10 | [#49](https://github.com/OpenCoven/coven-agents/issues/49) | BunsDev, admission coordinator | Verify real current-version access, revocation, duplicate accounting and exact settlement; verify #325’s fixed 24-hour enrollment and admission gates on the [combined protected Preview](https://github.com/OpenCoven/coven-agents/issues/51#issuecomment-7432574823) with the [operator rehearsal](release-readiness.md#operator-rehearsal-and-stop-procedure) | Approved audience and legitimate-account window, access/allowance evidence and conditional billing disposition |
| 11 | [#263](https://github.com/OpenCoven/coven-agents/issues/263) | Billing/release operator | Refresh Price/mode/Portal/jurisdiction and existing-obligation evidence, then execute test-mode Checkout through signed webhook, settlement and Portal | Complete dated billing receipt before paid sales; a complimentary pilot keeps sales off and requires separate approval |

PR #325 owns the complimentary pilot admission controls. Live pilot authorization remains a separate decision under #49 and #51. PR #291 owns the Astra catalog and selector qualification. PR #334 records the landed inspection contract, consumer decisions, and remaining release gates. [Pilot admission PR](https://github.com/OpenCoven/coven-agents/pull/325) · [Astra catalog PR](https://github.com/OpenCoven/coven-agents/pull/291)

## Authority reminder

Coven Agents owns product accounts, subscriptions, encrypted tenant harness credentials, Daytona execution, PostgreSQL run state, and bounded evidence. Other OpenCoven authorities remain external and are consumed through versioned references and adapters.

## Promotion model

An outcome advances only when:

1. dependencies are complete;
2. repository gates pass on the candidate;
3. the verification matrix cites retained evidence;
4. production-only claims have operator approval;
5. rollback and recovery criteria are explicit.

## Phase 0

### Planning authority

- Verify issue owners, blockers, and acceptance before advancing delivery.
- Link landed changes and their evidence from the delivery issue.
- Keep private task details out of public artifacts.

### Repository integrity

- Keep one worktree per task and no `AT RISK` worktree.
- Sign every commit and push branches before they become unattended.
- Keep dependency, route, environment, and package inventories executable.

### Evidence baseline

- Run the five repository gates.
- Record exact commit, command, exit status, date, and environment.
- Keep local evidence distinct from production approval.

## Wave 1

### Product authority and evaluation

- Maintain ADR-001 and ADR-002 as the execution and ownership boundaries.
- Keep the guest replay deterministic, sanitized, and resource-free.
- Keep internal contracts private and versioned.

### Security posture

- Keep subscriber authority server-derived and fail closed.
- Keep credential acquisition, Daytona configuration, and dispatch server-only.
- Extend evidence redaction and secret scanning when new formats are added.

### Operator and contributor workflow

- Keep incident, key rotation, cutover, and release runbooks current.
- Preserve local gate evidence because remote checks are intentionally absent.
- Require an explicit approval record for production promotion or destructive provider operations.

## Wave 2

### Execution safety

- Complete and verify least-privilege outbound policy.
- Prove tenant isolation across agent, run, event, credential, and sandbox access.
- Exercise capacity degradation without exposing credentials or provider internals.

### Contracts and capabilities

- Add harness support only with deterministic event translation and conformance evidence.
- Migrate the generic backend discriminator through a versioned dual-read, single-write process when the contract changes.

### Runner lifecycle

- Retain create, reuse, run, stream, stop, delete, and cleanup evidence.
- Prove operation idempotency and SSE cursor continuity under retries.
- Prove provider ambiguity converges through bounded reconciliation.

### Explainability

- Make queue, admission, cancellation, cleanup, and recovery states visible without exposing tenant or credential data.

### Durability

- Exercise restart and partial-write recovery against release-equivalent PostgreSQL.
- Prove exact attempt fencing and duplicate suppression.

## Later outcome envelopes

### Certify

Retain production-equivalent security, lifecycle, rollback, and recovery evidence with owner approval.

### Platform

Tune fairness, capacity, observability, and provider cost controls from measured behavior.

### Product data

Complete tenant-scoped retention, export, deletion, and audit-safe archive behavior.

### Operations

Rehearse incident response, credential rotation, provider resource inventory, and rollback on a documented cadence.
