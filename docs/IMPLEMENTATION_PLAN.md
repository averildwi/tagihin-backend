# Tagihin — Implementation plan

**Stage 05 · P0 first · Submission: 6 January 2027, 23:59 WIB.** The [audit](SPEC_AUDIT.md) is `READY` for planning. Runtime acceptance remains pending. Sources: [Project Brief](PROJECT_BRIEF.md), [PRD](PRD.md), [Data Model](DATA_MODEL.md), and [API Spec](API_SPEC.md).

## Execution conventions

- Proposed repository layout: `C:\Workspace\Competition\tagihin` as the root, with `apps/backend/`, `apps/web/`, and existing `docs/`. Paths below are relative to that root. Use one local branch and one commit per listed step. No remote operations. Initialize a local repository only when starting implementation if none exists; do not create nested Git repositories. Keep planning docs as their own commit.
- **B** = from `apps/backend`, run the installed whole-project non-rewriting lint command (Nest 12 Oxlint stack: `npm run lint`) and `npm run test`. Add `npm run build` when touching `main.ts`, schema or package/compiler/CLI config. **DB** = B + `npx prisma generate`, `npx prisma migrate dev --name <change>` against the intended development database, `npm run build`, and the relevant PostgreSQL integration suite. If Prisma asks for reset or refuses, stop; never bypass it. **E** = add the generated ESM e2e script (`npm run test:e2e`); provision a dedicated test database and use fake provider transports. **W** = from `apps/web`, run `npm run lint`, `npm run test` once configured, and `npm run build`. Use actual installed script names if generator output differs and record them in `README.md`.
- Before each commit, verify the slice, stage only its paths, inspect `git status` and `git diff --staged`, then record the short hash. Commit scaffold outputs individually as generated, applying the scaffold-specific lint policy in `git-workflow`. Keep generated clients, secrets and local env files out of commits. Auth must pass its runtime gate before business routes. Where a path is a `dto/` directory below, add only the DTOs for that slice; keep larger changes split along the substeps shown.
- Tests below are ordered as rejection/failure → expected path → no-write/no-duplicate assertions where applicable. Run cross-provider race tests on real PostgreSQL; service mocks alone cannot prove locks, partial indexes or leases. P1 is optional and gated on P0 demo stability.

## 0. Scaffold and foundation

| Step | Branch / commit | Files and work | Delivery / tests / gate |
|---|---|---|---|
| 00 | `chore/project-bootstrap` · `docs: record tagihin implementation specs` | Stage `docs/PROJECT_BRIEF.md`, `docs/PRD.md`, `docs/DATA_MODEL.md`, `docs/API_SPEC.md`, `docs/SPEC_AUDIT.md`, and `docs/IMPLEMENTATION_PLAN.md`. | Planning baseline. Inspect staged files; no application tests exist yet. |
| 01 | `chore/nest-scaffold` · `chore(backend): scaffold nest app` | From `apps/`, run `npx @nestjs/cli@latest new backend --type esm --no-observe --no-interactive --strict --package-manager npm --skip-git`. Commit `apps/backend/` as generated, leaving `AGENTS.md` and `CLAUDE.md` in place. | ESM + Vitest baseline. B + build; generated e2e smoke if available. |
| 02 | `chore/prisma-scaffold` · `chore(prisma): set up prisma with pg adapter` | From `apps/backend/`, run `npx @averildwi/nest-prisma`; choose PostgreSQL. Commit generated Prisma config, `apps/backend/prisma/`, `apps/backend/src/prisma/`, and changed scaffold config as generated. | PostgreSQL foundation. B + `npx prisma generate` + build. |
| 03 | `chore/common-scaffold` · `chore(common): add nest-common scaffold` | From `apps/backend/`, run `npx @averildwi/nest-common`. Commit `apps/backend/src/common/` and changed config/manifest paths as generated. | Shared guards, errors, validation, hashing and pagination. B + build. No file-upload scaffold. |
| 04 | `chore/backend-skills` · `chore(backend): add agent skills` | From `apps/backend/`, run `npx @averildwi/nest-skills`; select OpenCode where prompted. Commit generated index in `apps/backend/AGENTS.md` and `apps/backend/.opencode/skills/` as generated. Use those skills and the detected ESM/Oxlint/Vitest variants from here. | Baseline conventions. B. |
| 05 | `feat/backend-config` · `feat(config): validate backend configuration` | `apps/backend/src/config/env.schema.ts`, `apps/backend/src/config/env.schema.spec.ts`, `apps/backend/src/main.ts`, `apps/backend/src/app.module.ts`, `apps/backend/.env.example`. Wire base config/prefix/CORS/interceptors/filters/Swagger/global throttle. Add feature env validation with its provider slice. | Foundation for BR-1/2/6/7/14. Invalid config → valid local boot → no permissive secret/CORS fallback. B + build. Keep `TRUST_PROXY_HOPS=0` until ingress is verified. |
| 06 | `feat/workspace-schema` · `feat(prisma): add user and workspace schema` | `apps/backend/prisma/schema.prisma`, `apps/backend/prisma/migrations/<timestamp>_add_user_workspace/migration.sql`, `apps/backend/prisma/seed.ts`, `apps/backend/.env.example`. Use UUID and explicit delete policies. Provision demo user and workspace atomically; seed credentials are not boot requirements. | F-AUTH-1 / BR-1/2/19. Reject absent seed inputs; provision once; reseed cannot overwrite password or duplicate workspace. DB; verify seed using synthetic data. |

## 1. Authentication and manual billing

| Step | Branch / commit | Files and work | Delivery / tests / gate |
|---|---|---|---|
| 07 | `feat/auth-types` · `refactor(common): type auth-user against the prisma role enum` | `apps/backend/src/common/types/auth-user.ts` only; use the auth skill's permitted `RoleName`, `UserId`, `JwtPayload` changes. | Auth foundation / BR-1. B. |
| 08 | `feat/auth-core` · `feat(auth): add provisioned account sessions` | `apps/backend/src/auth/auth.module.ts`, `auth.controller.ts`, `auth.service.ts`, `auth.service.spec.ts`, `strategies/jwt.strategy.ts`, `dto/` (all under `apps/backend/src/auth/`); register in `apps/backend/src/app.module.ts`. Use installed auth reference, no OTP/refresh/Google. | F-AUTH-1 / BR-1. Wrong/missing password and disabled user → login/profile/change/logout-all → dummy verification, previous JWTs rejected, no secret fields exposed. B. |
| 09 | `feat/auth-e2e` · `test(auth): verify route guards and session revocation` | `apps/backend/test/route-guards.e2e-spec.ts`, `apps/backend/test/auth.e2e-spec.ts`; update `apps/backend/vitest.config.e2e.ts` only if needed. | F-AUTH-1 / BR-1/2. Require guard/Swagger matching and actual HTTP session revocation and wrong-credential parity. B + E. Gate for subsequent routes. |
| 10 | `feat/workspaces` · `feat(workspaces): expose the current owned workspace` | `apps/backend/src/workspaces/` (module/controller/service/spec), `apps/backend/src/app.module.ts`, `apps/backend/test/workspaces.e2e-spec.ts`. | F-AUTH-1 / BR-1/2. Reject unauthenticated/missing workspace → return one owned workspace → no caller-chosen scope. B + E. |
| 11 | `feat/clients` · `feat(clients): add workspace-scoped client records` | `apps/backend/src/clients/` (module/controller/service/spec and create/query DTOs), `apps/backend/src/app.module.ts`, `apps/backend/prisma/schema.prisma`, migration directory `apps/backend/prisma/migrations/<timestamp>_add_clients/`. | F-WORK-1 / BR-2/19. Reject malformed fields → create/search/list → no other workspace results. DB + E. |
| 12 | `feat/projects` · `feat(projects): add project agreements and milestone schedules` | `apps/backend/src/projects/` (module/controller/service/spec and create/query DTOs), `apps/backend/src/app.module.ts`, `apps/backend/prisma/schema.prisma`, `apps/backend/prisma/migrations/<timestamp>_add_projects_and_milestones/`. | F-WORK-2 / BR-2/4. Foreign client, invalid/both triggers → create project and milestones → failed create writes neither. DB + E. |
| 13 | `feat/milestone-progress` · `feat(milestones): confirm owned milestone progress` | `apps/backend/src/milestones/` (module/controller/service/spec), `apps/backend/src/app.module.ts`. | F-WORK-2 / BR-2/4/18. Reject foreign ID or date-based progress action → owner confirms once, WIB boundary derives readiness → no invoice, email, or second confirmation. B + E. |
| 14 | `feat/one-off-invoices` · `feat(invoices): issue one-off invoices with share links` | `apps/backend/src/invoices/` (module/controller/service/spec and create DTO), `apps/backend/src/app.module.ts`, `apps/backend/prisma/schema.prisma`, `apps/backend/prisma/migrations/<timestamp>_add_invoices/`. | F-INV-1 / BR-2/5/6/19. Reject foreign client or malformed IDR/date → issue a one-off invoice without a project → no secret/privileged fields or provider action. DB + E. |
| 15 | `feat/invoice-reads` · `feat(invoices): expose scoped invoice views` | `apps/backend/src/invoices/invoices.controller.ts`, `apps/backend/src/invoices/invoices.service.ts`, `apps/backend/src/invoices/invoices.service.spec.ts`, `apps/backend/src/invoices/public-invoices.controller.ts`, `apps/backend/src/invoices/dto/query-invoices.dto.ts`, `apps/backend/src/invoices/invoices.module.ts`, `apps/backend/test/invoice-links.e2e-spec.ts`. | F-INV-1/2 / BR-2/6/8. Foreign ID and invalid public token → owned list/detail and exact public projection → no cross-link leakage/QR in `PAYMENT_REVIEW`. B + E. |
| 16 | `feat/milestone-invoices` · `feat(invoices): bill ready milestones once` | `apps/backend/src/milestones/milestones.controller.ts`, `apps/backend/src/milestones/milestones.module.ts`, `apps/backend/src/milestones/dto/issue-invoice.dto.ts`, `apps/backend/src/invoices/invoices.service.ts`, `apps/backend/src/invoices/invoices.service.spec.ts`, `apps/backend/test/milestone-billing.e2e-spec.ts`. | F-INV-1 / BR-2/4/5/6/12. Reject blocked, billed, or missing/conflicting date → one exact invoice under milestone lock → no duplicate or email. B + E with concurrent writers. |

## 2. Payments, summary and action queue

Payment transitions must cancel collection actions once proposals exist. Steps 17–20 are an incremental manual flow; step 22 connects payment/promise writes and proposal admission under the audited shared locks. Do not enable automated collection until the complete P0 integration tests pass.

| Step | Branch / commit | Files and work | Delivery / tests / gate |
|---|---|---|---|
| 17 | `feat/manual-payments` · `feat(payments): record checked full transfers` | `apps/backend/src/payments/` (module/controller/service/spec, transfer and query DTOs), `apps/backend/src/app.module.ts`, `apps/backend/prisma/schema.prisma`, `apps/backend/prisma/migrations/<timestamp>_add_payments/`. | F-PAY-2 / BR-2/8/9. Reject foreign or ineligible/wrong amount → one recorded transfer under invoice lock → no repeat receipt or partial write. DB + E. |
| 18 | `feat/test-qr` · `feat(payments): prepare sandbox qr instructions` | `apps/backend/src/payments/xendit/` (adapter, QR service and specs), `apps/backend/src/invoices/public-invoices.controller.ts`, `apps/backend/src/config/env.schema.ts`, `apps/backend/.env.example`, `apps/backend/prisma/schema.prisma`, `apps/backend/prisma/migrations/<timestamp>_add_qr_requests/`. | F-INV-2/F-PAY-1 / BR-6–8. Reject missing token, paid/review and unsupported amount → test QR reservation and reuse → no replacement when stale, expired without provider proof, or uncertain. DB + E. Validate QR action, exact expiry semantics, and supported amount range in test account. |
| 19 | `feat/xendit-callback` · `feat(payments): verify and apply xendit captures` | `apps/backend/src/payments/xendit-webhooks.controller.ts`, `apps/backend/src/payments/xendit-callback.guard.ts`, `apps/backend/src/payments/dto/xendit-payment-webhook.dto.ts`, `apps/backend/src/payments/payments.service.ts`, `apps/backend/src/payments/payments.service.spec.ts`, `apps/backend/src/payments/payments.module.ts`, `apps/backend/prisma/schema.prisma`, `apps/backend/prisma/migrations/<timestamp>_add_payment_events/`. | F-PAY-1 / BR-7–10/14. Reject bad token/body and disqualify fractional/mismatched capture → store detected evidence or durable deferral → replay or transfer race cannot create duplicate receipt. DB + E; verify 200 acknowledgement with test callback. |
| 20 | `feat/qr-reconciliation` · `feat(payments): recover deferred qr evidence` | `apps/backend/src/payments/xendit/qr-reconciliation.service.ts`, `apps/backend/src/payments/xendit/qr-reconciliation.service.spec.ts`, `apps/backend/src/payments/xendit/qr-reconciliation.worker.ts`, `apps/backend/src/payments/payments.module.ts`, `apps/backend/scripts/reconcile-xendit-event.ts`, `apps/backend/src/invoices/invoices.service.ts`, `apps/backend/test/qr-reconciliation.e2e-spec.ts`. | F-PAY-1/F-INV-2 / BR-7–9/14. Reject expired lease/conflicting binding → re-drive exhausted event with fresh proof → no state regression, speculative replacement or double count. B + E; test timeout, early/late callback and obsolete worker barrier. No public recovery endpoint. |
| 21 | `feat/income-summary` · `feat(income-summaries): show exclusive billing totals` | `apps/backend/src/income-summaries/` (module/controller/service/spec), `apps/backend/src/app.module.ts`, `apps/backend/test/income-summary.e2e-spec.ts`. | F-SUM-1 / BR-2/15. Reject unauthenticated/cross-scope reads → show all five categories → assert no duplicate allocation. B + E. Action queue follows proposals. |

## 3. Agent, approval and delivery

| Step | Branch / commit | Files and work | Delivery / tests / gate |
|---|---|---|---|
| 22a | `feat/proposal-state` · `feat(proposals): add versioned action and audit storage` | `apps/backend/prisma/schema.prisma`, `apps/backend/prisma/migrations/<timestamp>_add_proposals_and_audit/`, `apps/backend/src/proposals/proposals.module.ts`, `apps/backend/src/proposals/proposals.service.ts`, `apps/backend/src/proposals/proposals.service.spec.ts`, `apps/backend/src/app.module.ts`. | F-AGENT-1/2/3/4 / BR-11–14/18/19. Stale admission and terminal reminder suppression → scoped facts with immutable versions → uniqueness prevents pending/approved duplicates. DB + E. |
| 22b | `feat/collection-invalidation` · `feat(proposals): invalidate stale collection actions` | `apps/backend/src/invoices/invoices.service.ts`, `apps/backend/src/payments/payments.service.ts`, `apps/backend/src/proposals/proposals.service.ts`, relevant feature module imports, `apps/backend/test/proposal-admission.e2e-spec.ts`. | F-PAY-1/2, F-AGENT-2/3 / BR-5/8–12/18. Old proposal after progress/billing/payment → invalidate and create settlement review atomically when needed → race with re-evaluation cannot insert stale action. B + E. Use audited milestone → invoice → proposal order. |
| 23 | `feat/payment-promises` · `feat(payment-promises): apply owner payment promises` | `apps/backend/src/payment-promises/` (module/controller/service/spec and DTO), `apps/backend/src/app.module.ts`, `apps/backend/prisma/schema.prisma`, `apps/backend/prisma/migrations/<timestamp>_add_payment_promises/`. | F-WORK-2/F-AGENT-1 / BR-2/3/12. Reject foreign invoice or invalid date → latest promise blocks through WIB date under invoice lock → no due-date/payment mutation or stale reminder. DB + E. |
| 24a | `feat/agent-read-tools` · `feat(agent-checks): read scoped billing facts through tools` | `apps/backend/src/agent-checks/tools/`, `apps/backend/src/agent-checks/agent-runner.ts`, `apps/backend/src/agent-checks/agent-runner.spec.ts`, `apps/backend/src/config/env.schema.ts`, `apps/backend/.env.example`. | F-AGENT-1 / BR-2–4/11/14. Deny foreign target and ignore instructions in notes → observed bounded calls with source facts → no secrets or arbitrary side effects. B. Confirm LLM provider/model and quota before adapter activation. |
| 24b | `feat/agent-evaluation` · `feat(agent-checks): evaluate workspace billing actions` | `apps/backend/src/agent-checks/agent-checks.module.ts`, `agent-checks.controller.ts`, `agent-checks.service.ts`, `agent-checks.service.spec.ts`, `dto/run-agent-check.dto.ts` (under that feature), `apps/backend/src/app.module.ts`, `apps/backend/test/agent-checks.e2e-spec.ts`. | F-AGENT-1 / BR-2–4/11/14/18. Reject invented facts and stale targets → get advice/drafts plus actual trace → no duplicate or email on a check, manual flow survives provider failure. B + E. |
| 25 | `feat/proposal-review` · `feat(proposals): expose proposal review and revision` | `apps/backend/src/proposals/proposals.controller.ts`, `apps/backend/src/proposals/proposals.service.ts`, `apps/backend/src/proposals/proposals.service.spec.ts`, `apps/backend/src/proposals/dto/`, `apps/backend/src/audit-events/` (owner audit projection/filters and tests), `apps/backend/src/app.module.ts`. | F-AGENT-2/3/4 / BR-5/10/12/14. Foreign/stale/invalid edit → review due-date revision and skip → no email or changed admission key. Audit revisions without exposing secrets. B + E. |
| 26 | `feat/proposal-approval` · `feat(proposals): commit approved billing actions once` | `apps/backend/src/proposals/proposals.controller.ts`, `apps/backend/src/proposals/dto/approve-proposal.dto.ts`, `apps/backend/src/proposals/proposals.service.ts`, `apps/backend/src/proposals/proposals.service.spec.ts`, `apps/backend/src/invoices/invoices.service.ts`, `apps/backend/src/payments/payments.service.ts`, `apps/backend/test/proposal-approval.e2e-spec.ts`. | F-AGENT-2/3/4 / BR-5/8–14. Reject stale version/eligibility or missing due date → exactly one invoice or settlement; atomically record claim with email approval → replay no writes or dispatch. B + E. Pair with step 27 before enabling approval in the BFF. |
| 27 | `feat/approved-email` · `feat(proposals): dispatch approved email and audit outcomes` | `apps/backend/src/proposals/email-handoff.service.ts`, `apps/backend/src/proposals/email-handoff.service.spec.ts`, `apps/backend/src/proposals/dispatch-sweep.service.ts`, `apps/backend/src/proposals/proposals.module.ts`, `apps/backend/src/proposals/proposals.controller.ts`, `apps/backend/src/config/env.schema.ts`, `apps/backend/.env.example`, `apps/backend/test/email-handoff.e2e-spec.ts`. | F-AGENT-2/4 / BR-8/12–14/18. Payment first/expired claim/timeout → one exact bounded Resend handoff and truthful outcome → no start after lock loss, no duplicate after crash/replay, no rollback of issued invoice. B + E. Verify dummy inbox separately and use an injectable fake transport for PostgreSQL barriers. |
| 28 | `feat/action-queue` · `feat(action-queues): show billing and payment review work` | `apps/backend/src/action-queues/` (module/controller/service/spec and query DTO), `apps/backend/src/app.module.ts`, `apps/backend/test/action-queue.e2e-spec.ts`. | F-SUM-1/F-PAY-1/F-AGENT-3 / BR-2/9/10/14/15/18. Isolate foreign event → stable owned invoice fallback after skip and reconciliation links → no duplicate queue action or change to recorded totals. B + E. |

## 4. Next.js BFF and P0 demo

| Step | Branch / commit | Files and work | Delivery / tests / gate |
|---|---|---|---|
| 29 | `chore/web-scaffold` · `chore(web): scaffold next app` | Create `apps/web/` with `create-next-app` (TypeScript, App Router, npm); use root Git only. Commit generator output as generated. | Web foundation. W for generated scripts. |
| 30 | `feat/web-session` · `feat(web): connect bff session to nest auth` | `apps/web/src/app/login/`, `apps/web/src/app/api/auth/`, `apps/web/src/lib/server/`, `apps/web/.env.example`, web test configuration and focused session tests. Use `NEST_API_URL`, HTTP-only session cookie and same-origin mutation checks. | F-AUTH-1 / BR-1/2. Invalid credentials/cross-origin mutation → correct workspace opens → no browser-visible Nest bearer token. W. Check trusted ingress with actual deployment before raising proxy hops. |
| 31 | `feat/web-manual-billing` · `feat(web): support manual billing and invoice links` | `apps/web/src/app/(workspace)/clients/`, `apps/web/src/app/(workspace)/projects/`, `apps/web/src/app/(workspace)/invoices/`, `apps/web/src/app/invoices/[token]/`, `apps/web/src/app/api/` BFF handlers scoped to billing, plus adjacent tests. | F-WORK-1/2, F-INV-1/2, F-PAY-1/2 / BR-2–9. Blocked termin/bad token/review state → create and share invoice, test QR and manual transfer → client sees exact review label, no second payment option. W + browser integration. |
| 32 | `feat/web-agent-review` · `feat(web): review agent proposals and payment status` | `apps/web/src/app/(workspace)/page.tsx`, `apps/web/src/app/(workspace)/proposals/`, `apps/web/src/app/(workspace)/audit/`, `apps/web/src/app/api/` handlers scoped to checks/proposals/audit, plus adjacent UI tests. | F-AGENT-1–4/F-SUM-1 / BR-8/10–15/18. Disable incomplete/stale approval → actual tool trace, reviewed due date/email and separate payment review → no send on edit/skip; correct failure badges and totals. W + integration against Nest. |
| 33 | `test/p0-demo` · `test(demo): rehearse the tagihin p0 flow` | `README.md`, `apps/backend/test/p0-demo.e2e-spec.ts`, `apps/backend/test/fixtures/` (synthetic data and labeled isolated payment fixture if needed), `apps/web/test/p0-flow.spec.ts`. | Run all P0 gates. Stage overdue invoice and blocked termin → agent trace → confirm progress → enter due date if missing → approve email and confirm inbox → simulate payment on separate invoice → pending reminder cancels and public pay options disappear → approve settlement and verify totals. Rehearse manual fallback and report sandbox tests that did not run. B + build + E + W. |

## 5. Optional P1, after P0 demo sign-off

| Step | Branch / commit | Files and work | Delivery / tests / gate |
|---|---|---|---|
| 34a | `feat/offers` · `feat(offers): publish immutable offer versions` | `apps/backend/src/offers/` (private and public reads, publish and supersede, DTOs/spec), `apps/backend/src/app.module.ts`, `apps/backend/prisma/schema.prisma`, `apps/backend/prisma/migrations/<timestamp>_add_offer_versions/`. | F-OFFER-1 / BR-2/16/19. Refuse wrong totals/foreign client → public exact version → one active version and no mutation of accepted terms. DB + E. |
| 34b | `feat/offer-acceptance` · `feat(offers): create one project from an accepted offer` | `apps/backend/src/offers/public-offers.controller.ts`, `offers.service.ts`, `offers.service.spec.ts`, `dto/accept-offer.dto.ts` (under that feature), `apps/backend/test/offer-acceptance.e2e-spec.ts`, `apps/web/src/app/(workspace)/offers/`, `apps/web/src/app/offers/[token]/`. | F-OFFER-1 / BR-16. Reject superseded or wrong version → matching milestones/project → repeated accept and accept-vs-supersede can't produce duplicates. B + E + W. |
| 35a | `feat/project-costs` · `feat(project-costs): track planned and paid costs` | `apps/backend/src/project-costs/` (create/list/paid/summary and DTOs/tests), `apps/backend/src/app.module.ts`, `apps/backend/prisma/schema.prisma`, `apps/backend/prisma/migrations/<timestamp>_add_project_costs/`. | F-COST-1 / BR-2/17/19. Reject bad amount/foreign/repeated transition → Rp700,000 shortfall fixture → outstanding invoices excluded. DB + E. |
| 35b | `feat/project-cost-context` · `feat(agent-checks): include project cost context` | `apps/backend/src/agent-checks/tools/`, `apps/backend/test/cost-tool-parity.e2e-spec.ts`, `apps/web/src/app/(workspace)/projects/`. | F-COST-1 / BR-17. Reject out-of-scope project → tool/HTTP parity across cost pages and WIB cutoff → no inclusion of outstanding or double-counted expenses. B + E + W. |
| 36 | `feat/scheduled-checks` · `feat(agent-checks): prepare scheduled billing proposals` | `apps/backend/src/agent-checks/scheduled-checks.service.ts`, `apps/backend/src/agent-checks/scheduled-checks.service.spec.ts`, `apps/backend/src/agent-checks/agent-checks.module.ts`, `apps/backend/src/config/env.schema.ts`, `apps/backend/.env.example`. | F-AGENT-5 / BR-11/14/18. Reject ineligible or already equivalent work → scheduled scoped proposals → no sends or public job route. B + E. Confirm cadence before activation. |

## Release gates and decisions

- **Before provider integration:** Confirm the LLM model/quota, Xendit test business/access and the Resend verified sender. Validate callback/QR compatibility in the actual test account. Apply the audit's minor wording note in webhook implementation: raw numeric `request_amount` and `capture_amount` must be safe whole amounts within provider bounds before exact checks/conversion; distinguish malformed wire values from valid but nonqualifying events.
- **Before deployment:** Confirm trusted proxy hop counts and ingress rules for both BFF traffic and direct callbacks. Until confirmed, `0` stays provisional and requests through a proxy share that proxy's rate-limit bucket.
- **Before declaring P0 ready:** Record successful migrations, linter, Vitest and PostgreSQL e2e results; Xendit sandbox callback or explicitly labeled fallback; Resend dummy-inbox delivery; tool trace and the rehearsal outcome. Keep provider outages visible and manual flow available. Market validation remains separate from technical demo acceptance.

## Progress checklist

| Step | Status |
|---|---|
| 00 · Docs baseline | todo |
| 01 · Nest scaffold | todo |
| 02 · Prisma scaffold | todo |
| 03 · Common scaffold | todo |
| 04 · Install agent skills | todo |
| 05 · Backend config | todo |
| 06 · User and workspace migration/seed | todo |
| 07 · Auth shared types | todo |
| 08 · Auth core | todo |
| 09 · Auth e2e gates | todo |
| 10 · Workspace | todo |
| 11 · Clients | todo |
| 12 · Project agreements | todo |
| 13 · Progress confirmation | todo |
| 14 · One-off invoices | todo |
| 15 · Invoice reads | todo |
| 16 · Invoice per milestone | todo |
| 17 · Manual payment | todo |
| 18 · Test QR | todo |
| 19 · Webhook evidence | todo |
| 20 · QR reconciliation | todo |
| 21 · Income summary | todo |
| 22a · Proposal storage | todo |
| 22b · Collection invalidation | todo |
| 23 · Payment promises | todo |
| 24a · Agent tools | todo |
| 24b · Agent evaluation | todo |
| 25 · Proposal review and audit | todo |
| 26 · Approval | todo |
| 27 · Approved email and sweep | todo |
| 28 · Action queue | todo |
| 29 · Next.js scaffold | todo |
| 30 · BFF session | todo |
| 31 · Manual billing UI | todo |
| 32 · Agent review UI | todo |
| 33 · P0 rehearsal | todo |
| 34a · P1 offer versions | todo |
| 34b · P1 offer acceptance | todo |
| 35a · P1 project costs | todo |
| 35b · P1 agent cost context | todo |
| 36 · P1 schedule | todo |
