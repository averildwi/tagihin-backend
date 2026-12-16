# Tagihin — Stage 04 specification re-audit

**Verdict: READY for P0 implementation planning.** No outstanding documentation blocker among the 12 original findings. The latest revisions close the approval-to-claim crash gap, specify how conflicting QR evidence is quarantined and how exhausted events are re-driven, and give proposal admission and its competing writers a common lock order. Runtime and demo acceptance are still pending.

**Scope:** Independent document review of `PRD.md`, `API_SPEC.md`, and `DATA_MODEL.md` against the 12 original findings, Prompt-kit 04, and the relevant Nest architecture, auth/security, Prisma, response, validation, and testing skills. `PROJECT_BRIEF.md` supplies the confirmed scope. Line numbers refer to the latest drafts. No migration, running app, provider account, or runtime tests were exercised.

## Disposition of the original findings

| # | Status | Evidence and conclusion |
|---|---|---|
| A01 | Closed in docs | `API_SPEC.md` L120/L142/L164 and `DATA_MODEL.md` L289/L391 put the claim and audit in the approval transaction. A pre-commit crash rolls everything back; a post-commit crash can become `UNCONFIRMED` via the sweep, with no replay even if the call never started. Only the request that committed the claim may hand off, under the invoice lock shared with payment/transfer writers. A payment that wins cancels a claimed but unsent issuance or reminder. The cutoff and cancellation now agree with `PRD.md` L78/L113–119/L159. |
| A02 | Closed in docs | `API_SPEC.md` L119/L122/L168–171 and `DATA_MODEL.md` L210–253/L389–390 specify the invoice-locked merge, authoritative same-reference binding, idempotence for the bound ID, and quarantine without overwriting the binding or allowing replacement. Stale writes cannot reopen expired attempts or clear quarantine. A verified bound capture can still be applied after expiry. Deferred events retain normalized facts and have persisted lease ID, expiry and attempt count; exhausted events remain visible and the operator can lease and re-drive the stored event through the same verification/apply path without changing its identity. Without authoritative proof, keep QR unavailable and retain the event. |
| A03 | Closed in docs | `API_SPEC.md` L104/L141–142/L165/L278 binds handoff to the invoice created by that approval, the exact revision, due date, recipient and `OPEN` state; substitutes only the linked share URL; preserves an issued invoice on email cancellation or failure. |
| A04 | Closed in docs | `API_SPEC.md` L104/L138/L166/L178 explicitly covers progress confirmation, manual issuance, issuance revision/approval and admission under the milestone lock; invoice-targeted writers share the invoice lock. Cross-entity order is milestone → invoice → proposal. Candidates are rechecked under lock; stale discards are counted separately from duplicates. `DATA_MODEL.md` L286/L310/L390–391 separates immutable equivalence (agreed date or missing-date sentinel) from revision eligibility (effective due date), so filling a date cannot open a second pending slot. Same-fingerprint terminal reminders stay suppressed; skipped settlement is eligible while evidence still needs review (`PRD.md` L88). |
| A05 | Closed in docs | `API_SPEC.md` L172/L178/L188 and `DATA_MODEL.md` L389 expose correlated reconciliation through owned queue and invoice projections, without raw provider fields or a second receipt. |
| A06 | Closed in docs | `PRD.md` L73/L190 and `API_SPEC.md` L108/L167 define latest-promise precedence, the inclusive promised date, and overdue starting the following WIB day. Evaluation, approval, handoff, and invalidation follow the same rule. |
| A07 | Closed in docs | `API_SPEC.md` L138/L143/L172/L178/L188 retains the owned invoice queue target and permits a workspace re-check after skip, including one-offs; verified evidence and suppression persist. |
| A08 | Closed in docs (P1) | `API_SPEC.md` L154/L176/L211 now agree on optional inclusive WIB `through`, owned cost references, and recorded receipts, paid costs, available funds, planned costs and shortfall independent of pagination. L178 requires multi-page parity with HTTP, the Rp700,000 shortfall and exclusion of outstanding invoices. P1 only. |
| A09 | Closed in docs | `API_SPEC.md` L66–69/L174 requires awaited dummy-hash verification for unknown/no-hash accounts, a valid real password before status checks, and old-JWT revocation assertions for both commands. |
| A10 | Closed for Stage 04; minor wording cleanup below | `API_SPEC.md` L15/L174 establishes validation before coercion, omission-only optionals and safe whole-number provider eligibility. L178 covers numeric JSON in string-IDR fields, omission vs. null, fractions and safe-integer/provider/`BIGINT` boundaries. |
| A11 | Closed by explicit policy | `API_SPEC.md` L14/L24–25/L29/L174/L267 retains foreign-ID `403` vs. missing `404` and discloses the existence trade-off. Public malformed/unknown tokens remain uniformly `404`; the owner boundary protects contents and actions (`PRD.md` L12/L72/L157). |
| A12 | Closed in docs | `API_SPEC.md` L14/L174 requires guard/Swagger metadata and HTTP credential/scope tests and names non-JWT credential mechanisms in Swagger descriptions. |

## Non-blocking specification cleanup

| # | Severity | Doc + section | Problem | Suggested fix |
|---|---|---|---|---|
| A10 | minor | `API_SPEC.md` callback L122 and lifecycle L174/L178 | The callback DTO describes `request_amount` and `capture_amount` as finite nonnegative numbers; the stricter whole-number/range rule is separately stated for eligible QR captures. | Cross-reference the eligibility rule at L122. Make clear that both numeric wire values are checked before coercion and must pass safe whole-number and provider-range checks before exact comparison or conversion for settlement. Keep the existing distinction between malformed fields and valid but nonqualifying evidence. |

## Prompt-kit 04 checklist

| Check | Result | Evidence |
|---|---|---|
| Guards, Swagger prefixes, role/active-field exclusion and one password policy | PASS | `API_SPEC.md` L14/L58–69/L174/L303 and route tables. `[PUBLIC]` means no JWT; document and callback routes still require their declared credentials. |
| Account non-enumeration, handler throttles, path parsing and ownership | PASS | `API_SPEC.md` L14/L17/L60–69/L100/L114–117/L174/L225–238; `PRD.md` L17–27/L71–72; `DATA_MODEL.md` L387. Proxy topology remains a deployment check. |
| Prisma mapping, timestamps, delete rules and DB-specific search | PASS | `DATA_MODEL.md` L12–14/L88–381/L412–422; `API_SPEC.md` L86; `PRD.md` L89. |
| Transaction boundaries and concurrency for multi-step writes and limits | PASS | `API_SPEC.md` L104/L119–122/L138–143/L164–171/L204–207; `DATA_MODEL.md` L389–392. Implementation must prove lock, lease and uniqueness behavior. |
| Markers, status codes, pagination, query validation and environment inputs | PASS | `API_SPEC.md` L5/L14–31, route tables/DTOs and L213–223. No query booleans. Provider acceptance of the callback envelope remains a sandbox check. |
| Feature/BR traceability, authorized state transitions and testable product logic | PASS | `PRD.md` L69–124/L170–188; `API_SPEC.md` L158–178/L240–284. Internal sweeps and re-drive are not HTTP routes. |

## Runtime acceptance gates (pending)

- **Dispatch and proposal admission — PostgreSQL plus fake Resend transport:** Prove the approval and claim roll back together, only the committing request can send, replay never sends, and the sweep preserves terminal outcomes. Test payment winning before handoff (zero calls), a held handoff winning (at most one call), and no start after grace or lock loss. Exercise the shared writer order, partial unique indexes, missing-date revision, stale candidate rejection, and approved/terminal equivalence suppression (`API_SPEC.md` L164–167/L178). Verify sender and dummy-inbox delivery separately for the demo (`PRD.md` L11/L84).
- **QR — PostgreSQL plus fake transport, then Xendit test account:** Race create completion, sweep and lookup; check that quarantine hides QR and blocks replacement, including when the quarantined attempt is no longer `ACTIVE`. Verify an expired/replaced lease cannot finalize, exhausted re-drive uses fresh proof, and a bound late capture follows the same one-payment rule without changing totals twice. Exercise owner-only reconciliation, early/replayed callbacks and review-page suppression. Validate the actual provider's QR action, expiry, amount limits, lookup and callback acknowledgement. If sandbox proof is unavailable, retain fail-closed behavior and use the labeled isolated fixture for demo coverage (`API_SPEC.md` L119–124/L168–172/L178/L290; `PROJECT_BRIEF.md` L58).
- **HTTP and deployment:** Run auth/Swagger metadata, document/callback scope, JWT revocation, WIB promise, settlement skip/re-check and money boundary tests. Confirm BFF and direct-callback ingress before raising `TRUST_PROXY_HOPS`; at provisional `0`, proxy requests share that proxy's rate-limit bucket. Confirm LLM model/quota and demonstrate an observed scoped tool trace (`API_SPEC.md` L17/L148/L174/L178/L294; `PRD.md` L11/L148/L168).
- **P1 only:** Run cost tool/HTTP parity at the same horizon over multiple pages and confirm scheduler cadence before enabling P1 (`API_SPEC.md` L154/L178/L211/L294).

## Owner/deployment question

1. What are the actual trusted proxy paths for BFF requests and direct Xendit callbacks, and what ingress rule enforces the intended access to Nest?
