# Tagihin — API specification

## Conventions

- Envelope and response markers → `nest-response-and-errors`.
- Swagger prefixes → `nest-architecture` rule 12.
- Auth endpoint names → `nest-auth-and-security` rule 21.
- DTO and configuration rules → `nest-validation-and-config`.

Contract draft from the reviewed [PRD](PRD.md) and [data model](DATA_MODEL.md). P1 routes are conditional and must not gate the P0 demo.

### Shared contract notation

- `JWT` below means `JwtAuthGuard` + `RolesGuard` with no role decorator. Only `FREELANCER` exists. Derive ownership from the authenticated user, never from body claims. All named `*Id` path parameters use `ParseUUIDPipe`. `token` uses a dedicated document-token pipe (43 base64url characters; opaque random credential, not an internal ID). Invalid and unknown public tokens use the same 404. Public routes are credential-scoped, with no JWT requirement.
- DTO notation: `uuid` = UUID string (`IsUUID`); `text(n)` = nonblank trimmed string with length 1–n; `email` = normalized valid address, max 254; `date` = strict real `YYYY-MM-DD` date only, e.g. `2027-01-05`; `instant` = valid ISO 8601 timestamp with offset; `idr` = canonical digit string, positive and within PostgreSQL signed `BIGINT` (validation before conversion); `version` = positive safe integer. `?` means optional, reject explicit null unless called out; `[]` with a stated size validates every nested item. The amount and date types are shared, not repeated ad hoc. Responses use digit strings for IDR, even signed/zero calculated values.
- List DTOs extend `PaginationDto`; `page=1`, `limit=20`, allowed `limit=1..100`. Sort `createdAt DESC, id DESC` unless specified. Enum filters use `IsEnum`. All endpoints are under `/api`, including auth; the BFF forwards app traffic, while Xendit calls NestJS directly. Never cache public pages or include document tokens, QR strings, auth secrets or message bodies in operational logs. No endpoint returns the raw persistence model.
- Throttle rates are requests/minute per caller/IP using the global guard: `G` = global 100; numerals = handler override. The BFF must preserve the trustworthy client IP per the skill; `TRUST_PROXY_HOPS=0` is provisional and means forwarded traffic shares the proxy's bucket until the deployment is verified.
- Error codes in route details reference the dictionary below. Apply `A`, `V`, `T` only when relevant: `A` to JWT routes, `V` to invalid input for routes with parameters/DTOs, `T` globally. `M` and `O` refer to owned-domain records, not public tokens. Unexpected DB/service failures are generic 500 and never expose provider bodies.

| Code | Status | Message | When |
|---|---:|---|---|
| A | 401 | Unauthorized | Missing, expired or revoked JWT |
| V | 400 | Validation failed | Bad DTO, field/enum value or UUID (field-specific errors via the skill) |
| M | 404 | Record not found | Private target or referenced record absent |
| O | 403 | Access denied | Private target or reference outside the owner's workspace |
| I | 400 | Invalid state | Target is not eligible for the requested action |
| D | 409 | Record already exists | Contended unique business key, unless explicit idempotency below |
| S | 400 | Proposal is no longer current | Stale version or eligibility changed |
| L | 404 | Link not found | Malformed or unknown public document token |
| Q | 503 | Payment instructions unavailable | QR setup is unavailable or outcome uncertain |
| T | 429 | Too many requests | Caller exceeds the route limit |

### Explicit response projections

`?` below means nullable in responses. All unnamed amount fields follow the IDR string contract. No security fields are implicitly included.

| Shape | Fields |
|---|---|
| `Profile` | `id`, `email`, `role`, `emailVerifiedAt?`, `createdAt` |
| `Workspace` | `id`, `displayName` |
| `Client` | `id`, `displayName`, `email`, `createdAt` |
| `Project` | `id`, `clientId`, `title`, `createdAt`; detail adds `milestones: Milestone[]` (bounded by project DTO) |
| `Milestone` | `id`, `label`, `amountIdr`, `trigger`, `readyOn?`, `progressCondition?`, `progressConfirmedAt?`, `agreedDueOn?`, `status: BLOCKED/READY/INVOICED`, `invoiceId?` |
| `Invoice` | `id`, `reference`, `clientId`, `milestoneId?`, `amountIdr`, `dueOn`, `status`, `createdAt`; private detail/create also return `shareUrl` |
| `PublicInvoice` | `reference`, `issuerName`, `clientName`, `amountIdr`, `currency: IDR`, `dueOn`, `status`, `statusLabel?`, `paymentOptions: {channel: QRIS, testMode: true, available: boolean}[]`; empty for `PAYMENT_REVIEW` or `PAID`, with status label `Pembayaran terdeteksi, sedang ditinjau` for `PAYMENT_REVIEW` |
| `QrInstructions` | `channel: QRIS`, `testMode: true`, `qrString`, `expiresAt` |
| `Promise` | `id`, `invoiceId`, `promisedOn`, `note?`, `createdAt` |
| `Payment` | `id`, `invoiceId`, `source`, `status`, `amountIdr`, `paidAt`, `recordedAt?`, `recordedById?`, `bankReference?` |
| `Fact` | `kind: MILESTONE/INVOICE/PAYMENT/PAYMENT_PROMISE/PROJECT_COST`, `recordId`, `summary` |
| `Proposal` | `id`, `type`, `status`, `version`, `milestoneId?`, `invoiceId?`, `reason`, `facts: Fact[]`, `dueOn?`, `recipientEmail?`, `emailSubject?`, `emailBody?`, `canApprove`, `approvedById?`, `approvedAt?`, `createdAt` |
| `Audit` | `id`, `proposalId?`, `actorKind`, `actorUserId?`, `action`, `version?`, `outcome?`, `createdAt`; proposal-scoped history can also return the immutable reviewed `revision?: {version, reason, facts, dueOn?, recipientEmail?, emailSubject?, emailBody?}` |
| `Offer` (P1) | `id`, `clientId`, `title`, `status`, `version`, `scope`, `totalIdr`, `schedule: MilestoneInput[]`, `acceptedAt?`, `shareUrl` |
| `PublicOffer` (P1) | `version`, `title`, `scope`, `status`, `totalIdr`, `currency: IDR`, `schedule: MilestoneInput[]` |
| `Cost` (P1) | `id`, `projectId`, `description`, `amountIdr`, `dueOn`, `status`, `paidAt?` |

## Auth and workspaces — P0

| Method | Path | Summary | Guard | Roles | Throttle | Success | Feature / BRs |
|---|---|---|---|---|---:|---|---|
| POST | `/api/auth/login` | [PUBLIC] Sign in | None | — | 5 | 200 | F-AUTH-1 / BR-1 |
| GET | `/api/auth/me` | [AUTH] Read profile | JWT | — | G | 200 | F-AUTH-1 / BR-1 |
| POST | `/api/auth/change-password` | [AUTH] Change password | JWT | — | 5 | 200 | F-AUTH-1 / BR-1 |
| POST | `/api/auth/logout-all` | [AUTH] End all sessions | JWT | — | G | 200 | F-AUTH-1 / BR-1 |
| GET | `/api/workspaces/current` | [AUTH] Read owned workspace | JWT | — | G | 200 | F-AUTH-1 / BR-1, BR-2 |

- **Login:** `LoginDto {email, password: IsCurrentPassword}` (e.g. `demo@example.test`, `sample-password`). `MessageResponse('Signed in')` → `{accessToken}`. 401 `Invalid credentials` for unknown email/wrong password; 403 `Account is disabled` only after password verification. No transaction; the BFF stores the token in a protected cookie and does not expose it to browser JavaScript.
- **Me:** no inputs. `MessageResponse('Profile loaded')` → `Profile`. No transaction; authenticated user only.
- **Change password:** `ChangePasswordDto {currentPassword: IsCurrentPassword, newPassword: IsNewPassword}` (e.g. `sample-password`, `new-sample-password`). `MessageResponse('Password changed')` → `{accessToken}`. 400 `Incorrect current password`. Atomic conditional write of password and token version; a concurrent stale change fails with the same current-password error. BFF replaces the session token.
- **Logout all:** no body. `MessageResponse('Sessions ended')` → `null`. Atomic token version increment; BFF clears the session cookie. No multi-step transaction.
- **Current workspace:** no inputs. Plain → `Workspace`. `M` if provisioning is incomplete. No transaction; resolve by owner ID, not by client-supplied workspace ID.

## Clients, projects and milestones — P0

| Method | Path | Summary | Guard | Roles | Throttle | Success | Feature / BRs |
|---|---|---|---|---|---:|---|---|
| POST | `/api/clients` | [AUTH] Create client | JWT | — | G | 201 | F-WORK-1 / BR-2, BR-19 |
| GET | `/api/clients` | [AUTH] List clients | JWT | — | G | 200 | F-WORK-1 / BR-2 |
| POST | `/api/clients/:clientId/projects` | [AUTH] Create project | JWT | — | G | 201 | F-WORK-2 / BR-2, BR-4 |
| GET | `/api/projects` | [AUTH] List projects | JWT | — | G | 200 | F-WORK-2 / BR-2 |
| GET | `/api/projects/:projectId` | [AUTH] Read project | JWT | — | G | 200 | F-WORK-2 / BR-2, BR-4 |
| POST | `/api/milestones/:milestoneId/confirm-progress` | [AUTH] Confirm progress | JWT | — | G | 200 | F-WORK-2 / BR-2, BR-4 |

`MilestoneInput`: `{label: text(120), amountIdr: idr, trigger: DATE/PROGRESS, readyOn?: date, progressCondition?: text(500), agreedDueOn?: date}`. Require exactly `readyOn` for `DATE` or `progressCondition` for `PROGRESS`, in addition to shared fields. Example: `{label:"Revision", amountIdr:"2400000", trigger:"PROGRESS", progressCondition:"Revision confirmed"}`.

- **Create client:** `CreateClientDto {displayName: text(120), email}` (e.g. `Studio Demo`, `studio@example.test`). `MessageResponse('Client created')` → `Client`. Single insert under owned workspace; email is not a unique business key.
- **List clients:** `QueryClientsDto {search?: text(100)}` matches name or email case-insensitively. `Paginated` → `Client[]`. Workspace-scoped list/count transaction.
- **Create project:** `CreateProjectDto {title: text(120), milestones: MilestoneInput[1..50]}` (e.g. `Website`, `[Revision example]`). `MessageResponse('Project created')` → `Project` with milestones. `M/O`. Transaction creates project and all milestones or none.
- **List projects:** `QueryProjectsDto {clientId?: uuid}`. `Paginated` → `Project[]`. Filter within owned scope, returning empty for unowned filter IDs; list/count transaction.
- **Read project:** path UUID only. Plain → `Project` with milestones; `M/O`. No write transaction; derive readiness using today's WIB date.
- **Confirm progress:** path UUID, no body. `MessageResponse('Progress confirmed')` → `Milestone`. `M/O/I` (`DATE` trigger). Conditional first confirmation sets the timestamp; a repeat returns the existing state. Never issue an invoice or email from this action.

## Invoices and payment promises — P0

| Method | Path | Summary | Guard | Roles | Throttle | Success | Feature / BRs |
|---|---|---|---|---|---:|---|---|
| POST | `/api/invoices` | [AUTH] Create one-off invoice | JWT | — | G | 201 | F-INV-1 / BR-2, BR-5, BR-6 |
| POST | `/api/milestones/:milestoneId/issue-invoice` | [AUTH] Issue milestone invoice | JWT | — | G | 200 | F-INV-1 / BR-2, BR-4–BR-6, BR-12 |
| GET | `/api/invoices` | [AUTH] List invoices | JWT | — | G | 200 | F-INV-1 / BR-2, BR-5 |
| GET | `/api/invoices/:invoiceId` | [AUTH] Read invoice | JWT | — | G | 200 | F-INV-1 / BR-2, BR-5, BR-6 |
| GET | `/api/public-invoices/:token` | [PUBLIC] Read linked invoice | Document token | — | 30 | 200 | F-INV-2 / BR-6, BR-8 |
| POST | `/api/invoices/:invoiceId/payment-promises` | [AUTH] Record payment promise | JWT | — | G | 201 | F-WORK-2 / BR-2, BR-3, BR-12 |

- **One-off invoice:** `CreateInvoiceDto {clientId: uuid, amountIdr: idr, dueOn: date}` (e.g. `"1800000"`, `2027-01-05`). `MessageResponse('Invoice created')` → `Invoice` with `shareUrl`. `M/O`. Transaction verifies client and creates issued invoice with public snapshots and independent share token; reference/token collision can be regenerated without sending email. Repeated independent create requests may represent different one-off invoices; no agreement-level key is inferred.
- **Issue milestone:** `IssueInvoiceDto {dueOn?: date}` (e.g. `2027-01-12`); use `agreedDueOn` when present, reject an override that disagrees with it, require owner input otherwise. `MessageResponse('Invoice issued')` → `Invoice` with `shareUrl`. `M/O/I/D` (not ready, missing/conflicting date, already billed). Lock the milestone before checking readiness, issuing and invalidating pending issuance proposals; enforce one invoice per milestone. No email on this manual route.
- **List invoices:** `QueryInvoicesDto {clientId?: uuid, status?: InvoiceStatus, dueFrom?: date, dueTo?: date}`; inclusive WIB date range, reject inverted range. `Paginated` → `Invoice[]` without links. Read list and count in one transaction under owned scope.
- **Read invoice:** path UUID only. Plain → `Invoice` with `shareUrl`; `M/O`. No transaction.
- **Read public invoice:** token only, no query/body. Plain → `PublicInvoice`; `L`. No writes. The document token grants read access to exactly one issued invoice. For `PAYMENT_REVIEW`, return the exact status label and zero payment options, without identifiers, notes, links to other records, or payment evidence.
- **Payment promise:** `CreatePaymentPromiseDto {promisedOn: date, note?: text(1000)}` (e.g. `2027-01-07`, `Client expects to pay Friday`). `MessageResponse('Payment promise recorded')` → `Promise`. `M/O`. Transaction appends the note and audit, and invalidates stale follow-up proposals. The latest promise blocks reminders through the promised WIB date, inclusive; it never overwrites invoice due date.

## Payments and callback — P0

| Method | Path | Summary | Guard | Roles | Throttle | Success | Feature / BRs |
|---|---|---|---|---|---:|---|---|
| POST | `/api/public-invoices/:token/prepare-qr` | [PUBLIC] Prepare linked test QR | Document token | — | 10 | 200 | F-INV-2, F-PAY-1 / BR-6–BR-8 |
| POST | `/api/invoices/:invoiceId/record-transfer` | [AUTH] Record checked transfer | JWT | — | 20 | 200 | F-PAY-2 / BR-2, BR-8–BR-9 |
| GET | `/api/payments` | [AUTH] List payments | JWT | — | G | 200 | F-PAY-1, F-PAY-2, F-AGENT-3 / BR-2, BR-9–BR-10 |
| POST | `/api/webhooks/xendit` | [PUBLIC] Receive payment status | Xendit callback token | — | 120 | 200 | F-PAY-1 / BR-7–BR-10, BR-14 |

- **Prepare QR:** token only, no caller-supplied amount or body. Plain → `QrInstructions`. `L/I/Q`. Require `OPEN` at reservation and before exposing instructions; reuse active QR or reserve one attempt transactionally. Confirm provider expiry before replacing a request; keep old references. Return `Q` for creating/uncertain/provider failure; an unknown create outcome must not spawn a second QR request. No provider I/O inside the transaction.
- **Record transfer:** `RecordTransferDto {amountIdr: idr, paidAt: instant, bankReference?: text(120)}` (e.g. `"1800000"`, `2027-01-04T14:12:00+07:00`, `BANK-DEMO-01`). `MessageResponse('Transfer recorded')` → `Payment`. `M/O/I` (exact amount required, invoice must be `OPEN`). Under the invoice lock, conditionally update `OPEN → PAID`, create the unique payment, cancel pending reminders and approved unsent collection email, and audit in one transaction. Retry after transition returns `I`; no second receipt.
- **List payments:** `QueryPaymentsDto {invoiceId?: uuid, status?: PaymentStatus, source?: PaymentSource}`. `Paginated` → `Payment[]`. Workspace-scoped list/count transaction; filter does not reveal another workspace's records.
- **Xendit callback (provider boundary):** verify `x-callback-token` with the test token and constant-time comparison. `XenditPaymentWebhookDto` projects consumed fields before validation against the [Payment webhook notification](https://docs.xendit.co/apidocs/payment-webhook-notification): `event` (documented payment event enum), `business_id: text(255)`, `created: instant`, `data: {business_id: text(255), payment_id: text(255), payment_request_id: text(255), reference_id: text(255), country: text(2), currency: text(3), channel_code: text(100), type: text(32), capture_method: text(32), status: documented provider enum, request_amount: finite nonnegative number, captures?: {capture_id: text(255), capture_timestamp: instant, capture_amount: finite nonnegative number}[]}`. Require nonempty captures for `payment.capture`; ignore unconsumed extension fields. Example: `payment.capture`, request `pr-…`, payment `py-…`, business `demo-business`, reference `tagihin-qr-demo`, `ID/IDR/QRIS/PAY/AUTOMATIC/SUCCEEDED`, one `cptr-…` capture for `1800000`. Verify both business IDs, channel, country, type, capture method, status, request ID and reference; require exactly one full capture. `MessageResponse('Webhook acknowledged')` → `null` after the durable decision, including no-op, replay or deferred reconciliation. `401 Invalid callback token`, `V` for malformed consumed fields, `500` for transient storage failure; no replay 409. In the invoice-locked transaction, deduplicate, claim `OPEN → PAYMENT_REVIEW`, store evidence and settlement review, cancel unsent collection emails and audit. Nonqualifying events create no receipt. Preserve late evidence if another payment won; persist a deferred capture for a known reservation without a bound request ID as described below.

**Xendit integration contract.** Use [Payments API v3](https://docs.xendit.co/docs/migrate-direct-per-method-apis-to-v3): `POST /v3/payment_requests`, `api-version: 2024-11-11`, `type: PAY`, `country: ID`, `currency: IDR`, `channel_code: QRIS`, `capture_method: AUTOMATIC`, `reference_id` from the QR reservation, `request_amount` from the invoice after a safe conversion to the provider's supported range. Read the returned QR presentation action, not an arbitrary action value. Configure Payment Requests v3 **Payment Status** test callback in the Dashboard. Use the provider's [test simulator](https://docs.xendit.co/apidocs/simulate-payment-test-mode) server/tool-side for demos; its `PENDING` response is not evidence. There is no public Tagihin simulation route. A labeled local fixture may drive the application service in isolated demo mode with synthetic data only.

## Agent checks, proposals and audit — P0 and P1

| Method | Path | Summary | Guard | Roles | Throttle | Success | Feature / BRs |
|---|---|---|---|---|---:|---|---|
| POST | `/api/agent-checks` | [AUTH] Run billing evaluation | JWT | — | 5 | 200 | F-AGENT-1 / BR-2–BR-4, BR-11, BR-14, BR-18 |
| GET | `/api/proposals` | [AUTH] List proposals | JWT | — | G | 200 | F-AGENT-1, F-AGENT-2, F-AGENT-3, F-AGENT-5 / BR-2, BR-11, BR-18 |
| GET | `/api/proposals/:proposalId` | [AUTH] Read current proposal | JWT | — | G | 200 | F-AGENT-2, F-AGENT-3 / BR-2, BR-12 |
| POST | `/api/proposals/:proposalId/revise` | [AUTH] Revise pending proposal | JWT | — | 20 | 200 | F-AGENT-2 / BR-2, BR-5, BR-12, BR-14 |
| POST | `/api/proposals/:proposalId/approve` | [AUTH] Approve current proposal | JWT | — | 10 | 200 | F-AGENT-2, F-AGENT-3 / BR-2, BR-5, BR-8–BR-14 |
| POST | `/api/proposals/:proposalId/skip` | [AUTH] Skip current proposal | JWT | — | 20 | 200 | F-AGENT-2, F-AGENT-3 / BR-2, BR-10, BR-12, BR-14 |
| GET | `/api/audit-events` | [AUTH] List audit events | JWT | — | G | 200 | F-AGENT-4 / BR-2, BR-14, BR-19 |

- **Evaluate:** `RunAgentCheckDto {projectIds?: uuid[1..20]}` (unique IDs; `{}` evaluates the current workspace, including one-off invoices). Plain → `{proposalCount, discardedStaleCount, trace: {tool, durationMs, outcome: OK/ERROR, recordCount}[]}`. `M/O` for explicit projects; 503 `Agent check unavailable` on agent failure. Provider/tool calls outside transactions; scoped reads and server validation precede transactional proposal/revision/audit creation. Conditional uniqueness prevents parallel duplicate proposals. P1 scheduler invokes the same service with a server-derived workspace and no HTTP ingress. Agent outputs are recommendations, never authority.
- **List proposals:** `QueryProposalsDto {status?: ProposalStatus, type?: ProposalType, invoiceId?: uuid, milestoneId?: uuid}`. `Paginated` → `Proposal[]`; list/count transaction scoped by workspace.
- **Read current:** path UUID only. Plain → `Proposal`; `M/O`, no write transaction. `canApprove` is false for advisory, terminal, ineligible or missing required due date.
- **Revise:** `ReviseProposalDto {version, dueOn?: date, emailSubject?: text(200), emailBody?: text(5000)}`; require one editable field, e.g. `{version:1,dueOn:"2027-01-12"}`. `MessageResponse('Proposal revised')` → `Proposal`. `M/O/I/S`. Due date fill only on issuance with no agreed due date; email edit only for issuance/reminder. Approval must target the new version; transaction conditionally advances `currentVersion`, appends immutable revision and audits. Issuance preview includes the share-link placement; the system inserts the issued link into that reviewed placeholder, never an agent-supplied URL.
- **Approve:** `ApproveProposalDto {version}` (e.g. `2`). `MessageResponse('Proposal processed')` → `{proposal: Proposal, invoiceId?, outcome: APPROVED/CANCELLED/EXECUTED/FAILED/UNCONFIRMED}`; no outcome implies inbox delivery. `M/O/I/S`: advisory, skipped, missing due date, stale version/facts or cancelled before approval. Same approved version replay returns the existing outcome (including in-flight) without dispatch; a different version is stale. Validate current scope, recipient and material facts. One transaction claims pending version, records approval and audit, then either issues the invoice and associates it with the proposal, or conditionally settles detected evidence and marks action executed. Reminder sends no invoice. Execute email via the bounded handoff below. Provider acceptance is `EXECUTED`, confirmed rejection is `FAILED`, and ambiguous result is `UNCONFIRMED`. An issued invoice survives email failure.
- **Skip:** `SkipProposalDto {version}` (e.g. `2`). `MessageResponse('Proposal skipped')` → `Proposal`. `M/O/I/S`. Conditional transition from current pending version and audit are atomic; skipping settlement does not clear evidence/reminder suppression.
- **List audit:** `QueryAuditEventsDto {proposalId?: uuid}`. `Paginated` → `Audit[]`; list/count transaction scoped to owner. Attach revision details only when the owner filters by proposal. No payment credentials or raw telemetry returned.

### Agent read tools (internal contracts, not HTTP endpoints)

The runner attaches workspace and optional project scope outside model-controlled input. Each tool returns a bounded page (`cursor?`, default 20, max 50) of typed facts. The agent must actually invoke relevant tools; a generated statement claiming a tool ran is not evidence. Build the demo trace from the runner's observed invocations; report sanitized metadata only. A full workspace check iterates bounded batches and records evaluated projects; no skipped batch is reported as checked.

| Tool | Model input | Read-only output / boundary |
|---|---|---|
| `read_project_milestones` | `{projectId?: uuid, cursor?}` | Owned `{projectId, title, milestoneId, amountIdr, status, trigger, readyOn?, progressCondition?, progressConfirmedAt?, agreedDueOn?, invoiceId?}`. Explicit ID must be in run scope. |
| `read_invoice_context` | `{invoiceId?: uuid, cursor?}` | Owned `{invoiceId, milestoneId?, amountIdr, dueOn, status, payment?: {id, source, status, amountIdr}, latestPromise?: {id, promisedOn, note?}}`. No share token, credentials or bank reference. Treat note as untrusted data. |
| `read_project_costs` (P1) | `{projectId: uuid, through?: date, cursor?}` | Owned `{projectId, through?, recordedReceiptsIdr, paidCostsIdr, availableIdr, plannedCostsIdr, shortfallIdr, costs: [{costId, amountIdr, dueOn, status}]}`. Totals are identical to HTTP for the same inclusive WIB horizon, independent of cost pagination. |

Candidate output is `{type, targetId, facts: [{kind, recordId}], reason, emailDraft?: {subject, body}}`. Persist only candidates with facts attributable to scoped tool results; regenerate authoritative amounts, due dates, recipient and eligibility from DB. No tool publishes invoices, dispatches email or records payment.

## Required lifecycle details

These rules refine the abbreviated endpoint descriptions above and define the P0 race and recovery contracts.

| Area | Required behavior |
|---|---|
| Dispatch cutoff (BR-8, BR-12–14) | Commit the one-time dispatch claim and audit in the same transaction as email approval. Only the request that committed the claim can hand off; replay never claims or sends. Crash before commit rolls back approval and claim; crash after commit (even before handoff) leaves a durable claim with an unknown outcome. Start a bounded handoff transaction: acquire the invoice row lock, re-read the still-approved claim and eligibility, and initiate one bounded Resend request while holding the lock through the result or timeout. Payment, manual transfer and promise writers take the same invoice lock. A payment that wins cancels pending reminders and any approved-but-unsent issuance/reminder, even if already claimed. Finalize outcome and audit atomically; if handoff rolls back or the process stops, never replay the claim. Every minute a sweep locks invoice first, then marks still-approved claims older than two minutes `UNCONFIRMED`; terminal/cancelled rows no-op. The entire bounded handoff (lock wait included) must fit inside the grace period, and provider timeout must be shorter than the DB timeout. A handoff arriving after grace or after lock loss must not start. Stable Resend idempotency key is defense in depth, not permission to retry. |
| Post-issuance eligibility | At handoff, check the invoice created and linked by this specific approval, not whether the milestone is still unbilled. Check invoice `OPEN`, owned scope, approved due date, reviewed recipient and revision. The only template substitution is the linked invoice's share URL at its reviewed placeholder. Preserve an issued invoice even if its email is cancelled or fails. |
| Proposal admission | Issuance admission, manual issuance, progress confirmation, issuance revision and issuance approval take the same milestone lock before reading eligibility or changing the invoice/proposal. Reminder and settlement writers (admission, revision, approval, payment, promise, and handoff) lock the invoice first. When multiple types are touched use milestone → invoice → proposal, never lock a milestone while holding an invoice. Revalidate under lock and discard stale candidates without a write. The immutable admission key uses action, target and authoritative facts, including the agreed due date or a missing-date sentinel on issuance. Revisions may supply a due date but only update revision eligibility, so they cannot collide or permit a duplicate pending proposal. Pending/approved duplicates return the existing proposal without a write; `discardedStaleCount` counts stale candidates, not duplicates. Exclude wall-clock day and generated message text from equivalence. For the same fingerprint, `SKIPPED`, `EXECUTED`, `FAILED`, or `UNCONFIRMED` reminders suppress reproposal. Skipped settlement can be proposed again when evidence still requires review. |
| Reminder boundaries | An open invoice becomes overdue the WIB day after `dueOn`. The latest payment promise, if any, blocks reminders through `promisedOn` inclusive, on evaluation, approval and handoff. A change of the latest promise invalidates relevant pending or approved-but-unsent reminders under the invoice lock. |
| QR attempt lifecycle | Reserve `CREATING` before provider I/O. With a documented usable QR action and expiry, persist `ACTIVE`; a verified provider rejection with no payment request becomes `UNAVAILABLE`. Timeout, crash or unknown response becomes `UNCONFIRMED` (internal sweep moves stale `CREATING` to that state; no re-create). `ACTIVE` becomes `EXPIRED` only on authoritative expiry; local expiry may hide an old QR immediately but never authorizes replacement on its own. Repeated prepare reuses active unexpired instructions or returns `Q` while unresolved, and rechecks invoice `OPEN` before returning. `PublicInvoice.paymentOptions[].available` is false while unresolved unless usable instructions are already available. Never display options on a review/paid invoice. Once a trusted lookup confirms the request, recover it to `ACTIVE`, `EXPIRED` or `UNAVAILABLE` as supported by verified provider state; do not release the slot on a plain timeout, missing response, or lookup failure. |
| Early or late callbacks | If the authenticated capture matches a reserved merchant reference but the provider request ID is not bound yet, persist `DEFERRED` with normalized facts, then acknowledge. A scheduled internal reconciliation pass looks up the callback's request ID with the test credential and requires matching business/reference, type, channel, currency and intended amount before atomically binding the ID and applying the stored capture under the invoice lock. The same worker retries transient lookup failures with backoff; exhausted attempts become `RECONCILIATION_REQUIRED` and remain visible. A repeat of the same webhook never creates a duplicate payment. Found QR attempts are retained even when expired; a late proven capture is matched to its original invoice and becomes a reconciliation issue if a payment already exists. An unrecognized reference never binds itself to an invoice. |
| Uncertain QR without callback | If no callback or response provides a request ID, an operator may locate it in the Xendit test Dashboard by the unique merchant reference. Use an internal maintenance command to run the same authenticated lookup and binding; never accept an operator-supplied status or amount as proof. If the provider offers no authoritative match or proof that replacement is safe, hold the attempt `UNCONFIRMED`, keep QR unavailable, show manual transfer as the freelancer's recording path, and use the explicitly labeled isolated demo fixture if needed. No client recovery endpoint or blind re-create. |
| QR writer precedence and re-drive | All create completions, sweeps, callback verification and maintenance lookups merge under the same invoice lock. Bind an unbound reservation only with an authoritative same-reference response or verified lookup; the same ID is idempotent. Never overwrite a bound ID. For conflicting IDs, retain the binding and mark the attempt quarantined without rewriting its lifecycle status; hide QR instructions and block further attempts for that invoice until operator reconciliation with provider proof. Retain a conflicting callback for review without applying it. A stale create completion or expiry check cannot reopen an expired attempt, clear quarantine, or overwrite newer reconciliation. Sweep only stale `CREATING` rows. A verified capture for the bound ID is still eligible after expiry, subject to invoice/payment invariants. Before each deferred lookup, conditionally reserve a persisted lease and increment `verificationAttempts`; only that lease may finalize its result. Expired leases are reclaimable within the attempt limit, and workers move exhausted events to `RECONCILIATION_REQUIRED` once no lease is active. Set `nextCheckAt` with backoff (1, 2, 4, 8 minutes between up to 5 attempts). The maintenance command can lease a stored exhausted event and re-drive the same verification and apply path using fresh provider proof, without changing event identity. If proof is absent or IDs conflict, leave it visible and create no payment. |
| Owner reconciliation and skipped settlement | Include `RECONCILE_PAYMENT` in the action queue `kind` filter and row shape with `invoiceId`, `eventId`, and `reconciliationStatus: NEEDS_REVIEW` (for a correlated deferred/exhausted/late matching event requiring attention); invoice detail projects only `eventId`, `createdAt`, `reconciliationStatus` and a safe reason, no raw provider fields. Totals are unchanged. If a settlement proposal is skipped, `REVIEW_PAYMENT` continues to link to the owned invoice; the owner can start a new workspace check from that invoice, including one-off invoices. |

Login verifies a precomputed dummy hash with awaited `HashingService.verify` for unknown users or users with no hash; only a valid real password reaches account status checks. Assert both paths and revocation after password change or logout-all. Check raw input type before implicit conversion for exact IDR/date types and reject explicit null on omission-only fields; eligible QR captures must be safe whole numbers in the provider-supported range before converting or comparing. The default private `403` still discloses that a supplied record ID exists; it never discloses its contents or enables actions. Document and callback tokens remain non-enumerable across workspaces. Implementation must pass the skill's guard/Swagger metadata test and HTTP tests for document scope and missing/incorrect callback credentials. Name non-JWT credential mechanisms in Swagger descriptions.

P1 cost facts use the same calculation and optional `through` date as the HTTP cost summary. `read_project_costs` returns recorded receipts, paid costs, available funds, planned costs and shortfall for that horizon, independent of list pagination, plus the scoped cost references in its page.

**Concurrency and recovery test gates:** Use PostgreSQL and synchronization barriers with fake provider transports. Cover payment before handoff (zero submissions), payment racing held handoff (at most one), crash before approval commit (no claim), crash after approval commit or after call (no replay), and sweep vs. finalization. Cover early callback, create timeout/crash, create completion vs. sweep and reconciliation, conflicting IDs, deferred retry exhaustion and maintenance re-drive, late capture, repeat prepare, and owner-scoped reconciliation. Assert stale evaluation vs. issuance approval/manual issue/payment/promise, equivalent approved and terminal reminder suppression, and revising a missing due date without changing admission identity. Cover WIB promise cutoff and skipped settlement fallback. Validate raw numeric input to IDR strings, omitted vs. explicit null, fractional provider captures, safe integer/provider range and signed `BIGINT` boundaries. For P1, test tool/HTTP parity over several pages for the same horizon, including the Rp700,000 shortfall and exclusion of outstanding invoices.

## Dashboard — P0

| Method | Path | Summary | Guard | Roles | Throttle | Success | Feature / BRs |
|---|---|---|---|---|---:|---|---|
| GET | `/api/income-summaries/current` | [AUTH] Read income totals | JWT | — | G | 200 | F-SUM-1 / BR-2, BR-15 |
| GET | `/api/action-queues/current/items` | [AUTH] List billing actions | JWT | — | G | 200 | F-SUM-1 / BR-2, BR-15, BR-18 |

- **Totals:** no inputs. Plain → `{currency: IDR, recordedIdr, detectedIdr, outstandingIdr, readyUnbilledIdr, notReadyIdr}`. Read consistent snapshot in a transaction; count each amount once by invoice state or unbilled milestone state. No write.
- **Queue:** `QueryActionQueueDto {kind?: REVIEW_PROPOSAL/REVIEW_PAYMENT/RECONCILE_PAYMENT/BILL_MILESTONE}`. `Paginated` → `[{kind, proposalId?, invoiceId?, eventId?, reconciliationStatus?, projectId?, milestoneId?, title, amountIdr?, dueOn?}]`. Payment-review rows point to the invoice and link to a pending settlement proposal when present. Deduplicate by target/action. Sort by reconciliation, review payment, review proposal, bill milestone, then relevant date and stable ID. Scoped list/count snapshot; no write.

## Offers and costs — P1

| Method | Path | Summary | Guard | Roles | Throttle | Success | Feature / BRs |
|---|---|---|---|---|---:|---|---|
| POST | `/api/offers` | [AUTH] Publish offer | JWT | — | 20 | 201 | F-OFFER-1 / BR-2, BR-16, BR-19 |
| GET | `/api/offers` | [AUTH] List offers | JWT | — | G | 200 | F-OFFER-1 / BR-2, BR-16 |
| POST | `/api/offers/:offerId/supersede` | [AUTH] Publish replacement offer | JWT | — | 20 | 200 | F-OFFER-1 / BR-2, BR-16 |
| GET | `/api/public-offers/:token` | [PUBLIC] Read linked offer | Document token | — | 30 | 200 | F-OFFER-1 / BR-16 |
| POST | `/api/public-offers/:token/accept` | [PUBLIC] Accept linked offer | Document token | — | 10 | 200 | F-OFFER-1 / BR-16 |
| POST | `/api/projects/:projectId/costs` | [AUTH] Plan project cost | JWT | — | G | 201 | F-COST-1 / BR-2, BR-17, BR-19 |
| GET | `/api/projects/:projectId/costs` | [AUTH] List project costs | JWT | — | G | 200 | F-COST-1 / BR-2, BR-17 |
| POST | `/api/project-costs/:costId/mark-paid` | [AUTH] Mark project cost paid | JWT | — | G | 200 | F-COST-1 / BR-2, BR-17 |
| GET | `/api/projects/:projectId/cost-summary` | [AUTH] Read project cost summary | JWT | — | G | 200 | F-COST-1 / BR-2, BR-17 |

- **Publish / supersede:** `PublishOfferDto {clientId: uuid, title: text(120), scope: text(2000), totalIdr: idr, schedule: MilestoneInput[1..50]}` (e.g. `Website`, `Design + implementation`, `"2400000"`, `[Revision example]`). `SupersedeOfferDto` has the same terms without `clientId`; preserve the original client. `MessageResponse('Offer published')` → `Offer`. `M/O/I/D` as applicable: client/offer absent or unowned, allocation mismatch or no longer published, competing version. Transaction checks exact milestone sum; superseding conditionally replaces published version with a new token, serializing against acceptance.
- **List offers:** `QueryOffersDto {clientId?: uuid, status?: OfferStatus}`. `Paginated` → `Offer[]`. Scoped list/count transaction.
- **Read public offer:** token only, plain → `PublicOffer`; `L`. Read one immutable version, no transaction or internal project links.
- **Accept:** `AcceptOfferDto {version}` (e.g. `1`), token scope only. `MessageResponse('Offer accepted')` → `{status: ACCEPTED, acceptedAt}`. `L/I` for superseded or wrong version. Same accepted version returns the prior result, including concurrent replay. Transaction claims published state and creates project and all milestones from the immutable snapshot, with unique project source.
- **Plan cost:** `CreateProjectCostDto {description: text(200), amountIdr: idr, dueOn: date}` (e.g. `Hosting`, `"2500000"`, `2027-01-07`). `MessageResponse('Cost planned')` → `Cost`. `M/O`. Single insert in owned project, no multi-step write.
- **List costs:** `QueryProjectCostsDto {status?: CostStatus, dueThrough?: date}` (inclusive WIB). `Paginated` → `Cost[]`. `M/O`; list/count transaction under owned project.
- **Mark paid:** `MarkProjectCostPaidDto {paidAt: instant}` (e.g. `2027-01-05T09:00:00+07:00`). `MessageResponse('Cost marked paid')` → `Cost`. `M/O/I` (already paid). Conditional single update from `PLANNED`.
- **Cost summary:** `ProjectCostSummaryDto {through?: date}` (e.g. `2027-01-07`, omit for all planned costs). Plain → `{currency: IDR, recordedReceiptsIdr, paidCostsIdr, availableIdr, plannedCostsIdr, shortfallIdr, through?}`. `M/O`; consistent read snapshot, no writes. Include only receipts tied to project milestones and only planned costs due on/before `through` when present. `shortfallIdr = max(0, plannedCostsIdr - availableIdr)`.

## Configuration

| Boundary | Variables |
|---|---|
| NestJS base | `DATABASE_URL`, `PORT`, `NODE_ENV`, `FRONTEND_URL`, `JWT_SECRET`, `JWT_EXPIRES_IN`, `TRUST_PROXY_HOPS` |
| Public URLs | `PUBLIC_APP_URL` for customer links |
| Payment | `XENDIT_TEST_API_KEY`, `XENDIT_TEST_CALLBACK_TOKEN`, `XENDIT_TEST_BUSINESS_ID`. Require test credentials only; no live toggle. |
| Email | `RESEND_API_KEY`, `MAIL_FROM` (verified sender) |
| Agent | `LLM_API_KEY`, `LLM_MODEL`; provider adapter and credentials confirmed before implementation. P1: `AGENT_CHECK_INTERVAL_MINUTES` when P1 scheduling is enabled. |
| Provisioning only | `DEMO_SEED_EMAIL`, `DEMO_SEED_PASSWORD`, `DEMO_WORKSPACE_NAME`; seed-only, never required at boot. |
| BFF only | `NEST_API_URL`; session cookies use secure/httpOnly settings and state-changing BFF requests require same-origin validation. |

## Access matrix

Each selector covers the exact routes in the named tables. “Own” includes every referenced domain record; no alternate role or admin override.

| Endpoints | Freelancer | Unauthenticated client | Xendit |
|---|---|---|---|
| Auth login | Valid credentials | May attempt login | No integration access |
| Auth me, change-password, logout-all; current workspace | Own | Deny | Deny |
| Clients, projects, milestones, private invoices/promises, transfer and payment list | Own | Deny | Deny |
| Public invoice read and prepare QR | Valid invoice token | Valid invoice token | No integration access |
| Xendit webhook | No JWT-based access | Deny | Valid test callback token |
| Agent checks, proposals, audit, dashboard | Own | Deny | Deny |
| Private offers, cost routes (P1) | Own | Deny | Deny |
| Public offer read and accept (P1) | Valid offer token | Valid offer token | No integration access |

## Coverage matrix

Paths below omit `/api`. The route tables map each endpoint back to a feature. P1 scheduling is an internal transition with observable proposals, not an unauthenticated job endpoint.

| Feature | Routes / trigger |
|---|---|
| F-AUTH-1 | `/auth/login`, `/auth/me`, `/auth/change-password`, `/auth/logout-all`, `/workspaces/current` |
| F-WORK-1 | `GET/POST /clients` |
| F-WORK-2 | `/clients/:clientId/projects`, `/projects`, `/projects/:projectId`, `/milestones/:milestoneId/confirm-progress`, `/invoices/:invoiceId/payment-promises` |
| F-INV-1 | `GET/POST /invoices`, `/invoices/:invoiceId`, `/milestones/:milestoneId/issue-invoice` |
| F-INV-2 | `/public-invoices/:token`, `/public-invoices/:token/prepare-qr` |
| F-PAY-1 | `/public-invoices/:token/prepare-qr`, `/webhooks/xendit`, `/payments` |
| F-PAY-2 | `/invoices/:invoiceId/record-transfer`, `/payments` |
| F-AGENT-1 | `/agent-checks`, `/proposals` |
| F-AGENT-2 | `/proposals`, `/proposals/:proposalId`, `/proposals/:proposalId/{revise,approve,skip}` |
| F-AGENT-3 | `/proposals`, `/proposals/:proposalId`, `/proposals/:proposalId/{approve,skip}`, `/payments` |
| F-AGENT-4 | `/audit-events` |
| F-SUM-1 | `/income-summaries/current`, `/action-queues/current/items` |
| F-OFFER-1 | `GET/POST /offers`, `/offers/:offerId/supersede`, `/public-offers/:token`, `/public-offers/:token/accept` |
| F-COST-1 | `GET/POST /projects/:projectId/costs`, `/projects/:projectId/cost-summary`, `/project-costs/:costId/mark-paid` |
| F-AGENT-5 | P1 scheduled `AgentChecksService.evaluateWorkspace`; observable in `/proposals` |

## Business-rule test targets

| Rule | Planned service method | Rejection or assertion |
|---|---|---|
| BR-1 | `AuthService.login/changePassword/logoutAll`, `WorkspacesService.current` | `UnauthorizedException` for bad/revoked credentials; verify onboarding creates one workspace and provisioning never overwrites credentials |
| BR-2 | `WorkspacesService.requireOwnership`, domain lookups | `ForbiddenException` on foreign target, `NotFoundException` on missing, no writes or cross-scope reads |
| BR-3 | `PaymentPromisesService.create`, `AgentChecksService.evaluateWorkspace` | Foreign invoice rejected; promise never mutates due date or payment state |
| BR-4 | `MilestonesService.confirmProgress/deriveStatus` | `BadRequestException` on invalid trigger action; date boundary in WIB |
| BR-5 | `InvoicesService.issueMilestone`, `ProposalsService.approve` | `BadRequestException` if blocked or missing date; `ConflictException` on duplicate manual issuance; exact authoritative amount |
| BR-6 | `InvoicesService.findPublic` | `NotFoundException` for invalid/unknown link; assert exact public projection |
| BR-7 | `PaymentsService.applyXenditEvent` and callback guard | `UnauthorizedException` for wrong token; replay/mismatch/non-success acknowledged with no receipt |
| BR-8 | `PaymentsService.applyXenditEvent`, `ProposalsService.dispatchApprovedEmail`, `InvoicesService.findPublic/prepareQr` | No dispatch when payment wins, no public QR/actions in review; `BadRequestException` when preparing QR for review/paid invoice |
| BR-9 | `PaymentsService.recordTransfer/applyXenditEvent` | `BadRequestException` on state/amount conflict for manual write; concurrent test leaves exactly one receipt and late-event reconciliation |
| BR-10 | `ProposalsService.approve/skip` | `BadRequestException` on stale settlement; skip preserves detected evidence; approval moves totals only once |
| BR-11 | `AgentChecksService.evaluateWorkspace`, `ProposalsService.approve` | Observed scoped tool calls, recommendation facts exist, `BadRequestException` for advisory or incomplete action |
| BR-12 | `ProposalsService.revise/approve/skip` | `BadRequestException` for stale version/facts; `ForbiddenException` for foreign proposal; no email on reject |
| BR-13 | `ProposalsService.dispatchApprovedEmail` | One handoff per approval even under retries, persist failure/uncertainty, preserve issued invoice |
| BR-14 | `AuditEventsService.list`, `AgentChecksService.evaluateWorkspace` | Scope audit; distinguish accepted, rejected, unknown; agent failure leaves manual paths usable |
| BR-15 | `IncomeSummariesService.current`, `ActionQueuesService.list` | Fixture covers every category and no double counting; queue targets are scoped |
| BR-16 | `OffersService.publish/supersede/accept` | `BadRequestException` on mismatch or superseded state; concurrent acceptance produces one project |
| BR-17 | `ProjectCostsService.markPaid/summarize` | `BadRequestException` on incompatible transition; Rp700,000 fixture and outstanding invoices excluded |
| BR-18 | `AgentChecksService.evaluateWorkspace` | Parallel checks create one equivalent pending proposal; scheduler cannot dispatch |
| BR-19 | Private route catalog and relational constraints | No delete handler, no `deletedAt`, referenced history cannot be removed |

## Gaps in PRD and provisional contract decisions

| Item | Draft contract / remaining validation |
|---|---|
| QRIS product, expiry, supported amount and uncertain creation | Payments API v3 is supported by the referenced documentation. Check the actual QR action descriptor, expiry field, numeric limits, authoritative expiry lookup, and ambiguous-create reconciliation in the demo account before freezing the QR adapter. Until then, fail closed on uncertainty and do not automatically replace it. |
| Eligibility cutoff | Overdue only, starting the WIB day after `dueOn`; the latest promise blocks through its promised date. These draft defaults can be adjusted before implementation if desired. |
| Provider outage | An approved action has no dedicated resend flow, and failed issuance email leaves the link shareable. The check service must not bypass this by reproposing the exact same reminder solely because sending failed. |
| Milestone limits and guarantee at handoff | Field/batch limits here are proposed technical constraints, not product limits agreed in the brief. Verify race handling with PostgreSQL and a fake Resend transport: payment confirmed before handoff suppresses the message; already submitted messages cannot be recalled. |
| Deployment/model | Confirm proxy hops separately for BFF and callback ingress, select LLM provider/model, and pick P1 scheduler interval if enabled. |

## Stage 03 self-check

- [x] 1. Pass — routes declare guards and guard-derived prefixes, including non-JWT document and callback credentials.
- [x] 2. Pass — plural resource paths under `/api`, named actions return 200, and profile is `/auth/me`.
- [x] 3. Pass — resource collections have pagination and declared filters; UUID params and document tokens have explicit parsing. Bounded embedded projections are not list endpoints.
- [x] 4. Pass — login and password change use the auth skill's limits; sensitive app/provider endpoints have overrides.
- [x] 5. Pass — only core auth routes are enabled; no OTP, self-registration, Google or refresh.
- [x] 6. Pass — user role, active status, token version, provider status and workspace identity are not assignable through authenticated request DTOs. Webhook status is a provider event field only.
- [x] 7. Pass — login conflates unknown email and wrong password; there is no account lookup or registration against the user store.

These checks are document-level; provider behavior, schema validation, and concurrency behavior have not been exercised in a running app.
