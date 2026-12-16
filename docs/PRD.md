# Tagihin — Product Requirements Document

**Status:** Draft for approval · **Source:** Brainstorming PRD v0.2 and [confirmed Project Brief](PROJECT_BRIEF.md) · **Submission:** 6 January 2027, 23:59 WIB

## 1. Overview

Indonesian digital freelancers who handle their own project billing must reconcile chat agreements, work progress, invoices, and payments before deciding what to bill or follow up on. Tagihin shows where each amount stands and lets an agent prepare evidence-backed actions. The freelancer retains control over client email and agent-proposed settlement. Clients can view invoices and test payment instructions without creating accounts.

**Success criteria**

- P0 demo: show the agent's tool-call trace as it reads workspace records and identifies a blocked milestone and a pending reminder. Confirm milestone progress, approve the reviewed invoice and email, and verify that the dummy inbox receives one email. Use a separate invoice to demonstrate a verified test payment canceling its pending reminder and hiding payment options on its public page before the freelancer approves settlement.
- Replaying the same callback or approval produces zero duplicate recorded payments or emails. Cross-workspace requests expose no protected data or actions.
- For product validation, test with approximately five freelancers. For each participant, record elapsed time and correctness when deciding the next billing action in Tagihin and in their usual workflow. Report both results; the demo is not evidence of faster collections or market demand.

## 2. Roles and permissions

`FREELANCER` is the only application role. Public visitors, the agent, and external providers are actors, not entries in the application role enum. Signed-in operations use authentication plus workspace ownership; no separate role gate or per-resource role is needed in this MVP.

| Capability | `FREELANCER` | Public visitor | Agent / provider |
|---|---|---|---|
| Sign in and access private workspace records | Own workspace only; account pre-provisioned | May attempt login; no self-registration | Agent can read only scoped facts for its evaluation; provider has no private read access |
| Manage clients, projects, milestones, notes, invoices and P1 costs/offers | Own workspace only | No | No authoritative edits by the agent |
| Open public invoice or P1 offer | Valid link | Valid link; only scoped fields | No additional access |
| Accept P1 offer | Valid offer link | Valid offer link | No |
| Propose actions; review, edit, skip or approve actions | Own workspace; may request an evaluation and review its proposals | No | Agent evaluates and proposes, never approves |
| Record a transfer or approve detected settlement | Own workspace only | No | Authenticated provider callback can supply evidence only |
| Execute approved action | Owner approval required for exact reviewed action | No | System executes after validating approval and current eligibility; cannot grant approval to itself |

## 3. Glossary

- **Workspace:** Private business boundary owned by one freelancer.
- **Milestone (termin):** One billable installment of a project, with a fixed amount and a billing trigger.
- **Proposal:** Versioned agent recommendation with supporting facts and a related record; only executable types can be approved.
- **Detected payment:** Full verified payment evidence awaiting owner confirmation; excluded from recorded receipts.
- **Recorded payment:** A full payment confirmed through review or manually recorded after the workspace owner checks the bank transfer.
- **Outstanding invoice:** An issued invoice with neither a recorded payment nor a verified payment awaiting review, for income summary purposes.
- **Payment promise:** An owner-entered client note indicating a future expected payment date; it is neither payment evidence nor a due-date change.
- **IDR:** Indonesian rupiah; totals in this PRD are whole rupiah.

## 4. Features

### P0 — demo release

| ID | Goal and actor | Given / When / Then acceptance |
|---|---|---|
| F-AUTH-1 | Let a provisioned freelancer sign in and manage their session. | Given an active demo account with a workspace, when its owner signs in with valid credentials, then that workspace opens directly. Given valid credentials for the current session, when the owner changes their password or signs out everywhere, then previously issued sessions are rejected. |
| F-WORK-1 | Let a freelancer register and find their own clients. | Given a signed-in owner, when they add a client with name and email, then it is available for that owner's invoices and projects and inaccessible to other workspaces. |
| F-WORK-2 | Let a freelancer enter agreed projects, billing triggers, and client payment promises. | Given an owned client, when the owner adds milestones with date or progress triggers, then only milestones with satisfied triggers are ready; confirming progress unlocks the matching milestone. Given an active payment promise, when the agent checks an eligible follow-up, then it can explain why waiting is recommended and cite the note. |
| F-INV-1 | Let a freelancer issue a one-off invoice or bill a ready milestone manually. | Given an owned client, when the owner creates a one-off invoice with its amount and due date, then it works without a project. Given the same client has a project, when a ready milestone is billed with an explicit invoice due date, then exactly one distinct invoice uses that milestone's amount and the one-off invoice is unchanged. |
| F-INV-2 | Let a link holder open an issued invoice. | Given a valid share link, when a client opens it without signing in, then they see only that invoice's customer-facing details and applicable payment instructions. Given the invoice is in `PAYMENT_REVIEW`, when the client opens or reloads the page, then it displays “Pembayaran terdeteksi, sedang ditinjau” and offers no payment instructions or actions. Given an invalid link, then no private data is exposed. |
| F-PAY-1 | Let Xendit test-mode QRIS provide payment evidence. | Given an issued unpaid invoice, when a trusted callback reports the exact amount and matching reference for a successful test payment, then one detected payment appears for review and any pending reminder is cancelled. A duplicate callback or mismatched payment never creates a second receipt or marks the invoice paid. |
| F-PAY-2 | Let a freelancer record a full bank transfer checked outside Tagihin. | Given an issued invoice without verified payment awaiting review, when the owner records the full checked transfer, then it is recorded once, the invoice is paid, and pending reminders are cancelled. |
| F-AGENT-1 | Let the agent evaluate owned billing records and explain its recommendation. | Given one or more owned projects and records, when the freelancer requests a check, then the agent actually calls tools to read the relevant workspace data and recommendations cite the retrieved facts, related record and required next step. The tool-call trace can be shown in the P0 demo. A blocked milestone or missing context is explained without an executable action that assumes the missing fact. |
| F-AGENT-2 | Let a freelancer review and control invoice and reminder emails. | Given a pending issuance or reminder proposal, when the owner edits or skips it, then nothing is sent. Given a ready milestone with no agreed invoice due date, when the owner reviews its issuance proposal, then approval is unavailable until they enter a due date and that date appears in the version being reviewed. When they approve the current eligible version, then issuance proposals publish one invoice and send the reviewed email, and reminders send only the reviewed email. Repeated approval sends no duplicate. |
| F-AGENT-3 | Let a freelancer review and approve settlement. | Given an invoice with verified payment awaiting review, when the owner approves the current settlement proposal, then the detected payment becomes recorded and the invoice becomes paid. Until approval it stays separate from receipts. |
| F-AGENT-4 | Let a freelancer inspect action history and failures. | Given an agent action, when its history is viewed, then it shows what was proposed, who approved if applicable, and the outcome. Given provider rejection or an unknown outcome, then it does not show as sent. |
| F-SUM-1 | Let a freelancer see where their money stands and what needs attention. | Given invoices and milestones across states, when the owner opens the dashboard, then recorded receipts, detected payments awaiting review, outstanding invoices, unbilled ready milestones and unready milestones are shown separately. Queue items open the related owned record. |

### P1 — only after P0 is stable

| ID | Goal and actor | Given / When / Then acceptance |
|---|---|---|
| F-OFFER-1 | Let a freelancer share an offer and a client accept it without an account. | Given a published offer with price, scope and milestone schedule, when its link holder accepts the displayed version, then exactly one project copies the terms of that version, even on repeated acceptance. |
| F-COST-1 | Let a freelancer plan direct project costs and understand resulting shortfalls. | Given Rp1,800,000 recorded receipts and Rp2,500,000 in planned costs with no paid costs, when viewing the project, then it shows a Rp700,000 shortfall. An outstanding invoice does not reduce it. The agent can cite upcoming planned costs and the recorded funds available. |
| F-AGENT-5 | Let the system prepare proposals on a schedule. | Given an eligible workspace, when a scheduled check runs, then it uses the same rules as a manual evaluation, does not duplicate equivalent pending proposals, and sends no email without approval. |

## 5. Business rules

| ID | Testable rule |
|---|---|
| BR-1 | A provisioned active freelancer signs in to exactly one owned workspace. Unknown email and wrong password are indistinguishable. No public sign-up, email OTP, Google sign-in, or refresh. Password change and sign-out-everywhere invalidate prior sessions. |
| BR-2 | Private reads, writes, reviews, and agent evaluations are confined to the authenticated owner's workspace. Referenced clients, projects, milestones, invoices and proposals must all belong to that workspace. |
| BR-3 | The workspace owner can attach a dated payment promise to an owned client and relevant invoice. The latest promise takes precedence and blocks reminders through its promised date in WIB, including already proposed reminders. It cannot confirm a payment or change the invoice due date. |
| BR-4 | A milestone has a positive IDR amount and one date or owner-confirmed progress trigger. It is ready on or after its trigger date in Asia/Jakarta, or once the owner confirms its required progress. A project requires at least one milestone. |
| BR-5 | A milestone can be billed only when ready, and only once. Its invoice takes the milestone amount, never a caller-supplied override. The readiness trigger determines when the invoice may be issued; the invoice due date determines when the client must pay. Do not infer the due date from readiness. If the agreement does not specify a due date, the owner must enter one before manually issuing the invoice or approving the agent's issuance proposal. The due date must appear in the proposal version the owner reviews and approves. A one-off invoice has its own positive IDR amount and due date, requires a client, and does not require a project or milestone. |
| BR-6 | Each issued invoice's share link is unguessable, independent of its internal identifier and scoped to that invoice. The public view includes only invoice reference, issuer/client display names, amount, due date, customer-facing status and applicable payment instructions. |
| BR-7 | QRIS is Xendit test mode only. Only a trusted success event with matching invoice payment reference, exact amount and currency can establish verified payment. Unknown, mismatched, or non-success events do not establish it. Replayed events and distinct callbacks for the same payment cannot generate duplicate evidence or receipts. |
| BR-8 | A full verified payment awaiting review suppresses further collection, cancels pending and approved-but-unsent collection emails, and leaves the invoice internally in `PAYMENT_REVIEW` until the freelancer approves settlement. Its public page shows “Pembayaran terdeteksi, sedang ditinjau” and provides no QR code, payment instructions, or payment action. Email handoff and committing verified or manually recorded payment have a single order: if payment commits before submission to the email provider starts, do not submit. This applies to reminder and issuance email; starting submission does not guarantee delivery and cannot be recalled. |
| BR-9 | Each invoice supports one full recorded payment. The owner can record an externally checked transfer for the exact amount only while the invoice is open. Detecting payment, approving settlement and recording a manual transfer must not result in double counting under concurrent requests. A later verified callback for an already recorded invoice does not create a second receipt and is surfaced as a reconciliation issue. |
| BR-10 | Only approval of a current settlement proposal for the invoice's verified evidence moves it to recorded/paid. Skipping the proposal does not discard evidence or reopen collection. |
| BR-11 | The agent calls tools to read actual facts within workspace scope and can show the call trace in the demo; the system determines amounts, trigger status and permissible actions. Issuance requires a ready unbilled milestone and a due date per BR-5; a reminder requires an overdue open invoice; settlement requires verified evidence awaiting review. Wait or missing-context recommendations cannot be executed. An issuance proposal missing only its due date may be shown for review, with approval blocked until the owner fills it in. |
| BR-12 | Only the owner can approve or skip a pending proposal. Owners may edit outbound message text or supply a missing invoice due date before approval; either change produces a new reviewable version. Approval binds action, target, recipient, content, invoice due date where applicable, and eligibility facts that were reviewed. A stale version or changed material condition cannot execute. |
| BR-13 | An issuance approval covers one invoice and its reviewed email; a reminder approval covers just its reviewed email. Only one dispatch per approved action is allowed. An email failure does not undo an issued invoice; its link remains shareable. Provider-confirmed rejection is failed; an ambiguous outcome stays unconfirmed and is not blindly retried. |
| BR-14 | Record proposal creation and revisions, approver identity/time, skips, cancellations, execution and outcomes. Only a positive provider response can be shown as accepted for sending; inbox delivery must be demonstrated separately. If agent evaluation fails, manual billing and transfer entry stay available. |
| BR-15 | Each amount appears in one dashboard category at a time. Classify invoiced milestones by their invoices, not again as unbilled. Verified payments awaiting review are separate from receipts and actionable outstanding balances. Queue items show owned records needing review or billing attention. |
| BR-16 | P1: only the active published offer version can be accepted. Acceptance binds its displayed price, scope and schedule; milestone amounts sum to the offered price. The same version produces at most one project. A superseded version cannot create a project. |
| BR-17 | P1: a project cost records a positive amount, required payment date, and planned/paid status. Available project funds equal recorded project receipts minus paid direct costs; compare against planned costs, considering due dates. Outstanding invoices and uninvoiced milestones are excluded. Show figures as project records, not bank balance or profit. |
| BR-18 | Equivalent pending or approved proposals for the same target and unchanged action facts are not duplicated. With unchanged material facts, a reminder is not reproposed after it is skipped, dispatched, rejected by the provider, or marked unconfirmed; a new calendar day alone does not qualify. Skipped settlement may be proposed again as long as review is still needed. P1 scheduled evaluations use the same eligibility rules and do not bypass review. |
| BR-19 | No app-facing delete action or soft delete in the MVP. Preserve invoice, payment, approval and audit history. |

## 6. State machines

```text
Milestone: BLOCKED --trigger met--> READY --issue invoice--> INVOICED
Invoice:   OPEN --verified QRIS--> PAYMENT_REVIEW --approve settlement--> PAID
           OPEN --record full transfer----------------------------------> PAID
Payment:   (none) --verified QRIS--> DETECTED --approve settlement--> RECORDED
           (none) --record full transfer----------------------------> RECORDED
Proposal:  (new) --> ADVISORY | PENDING
           PENDING --edit--> PENDING (new version)
           PENDING --> SKIPPED | CANCELLED | APPROVED
           APPROVED --> CANCELLED | EXECUTED | FAILED | UNCONFIRMED
Offer P1:  PUBLISHED --> ACCEPTED | SUPERSEDED
Cost P1:   PLANNED --> PAID
```

| Entity and transition | Trigger / actor | Effect |
|---|---|---|
| Milestone → `BLOCKED` or `READY` | Owner enters agreement | Derive state from the trigger; the same rule detects future date-based readiness without scheduling an agent check. |
| Milestone `BLOCKED` → `READY` | Time reaches trigger date or owner confirms progress | Allows invoicing; does not send anything. |
| Milestone `READY` → `INVOICED`; invoice created `OPEN` | Owner manually issues an invoice with a due date or approves an eligible proposal showing that due date | Publish one invoice with share link; the approved agent route also dispatches reviewed email. |
| Invoice created `OPEN` (one-off) | Owner creates invoice | Publish with share link. |
| Invoice `OPEN` → `PAYMENT_REVIEW`; payment → `DETECTED` | Trusted qualifying Xendit callback | Link evidence, suppress collection, cancel pending reminders and approved but unsent collection email, and show the amount for owner review. The public page shows “Pembayaran terdeteksi, sedang ditinjau” and hides payment options. |
| Invoice `PAYMENT_REVIEW` → `PAID`; payment `DETECTED` → `RECORDED` | Owner approves current settlement proposal | Move amount from review to recorded receipts. |
| Invoice `OPEN` → `PAID`; payment created `RECORDED` | Owner records full checked transfer | Add one receipt, suppress collection, and cancel pending reminders and approved but unsent collection email. |
| Proposal created `ADVISORY` or `PENDING` | Evaluation, or qualifying payment makes settlement review available | Advisory is informational; pending requires owner review. |
| Proposal `PENDING` → `PENDING`, `SKIPPED`, or `APPROVED` | Owner edits, skips, or approves | Preserve prior review versions; only approval of the current version authorizes execution. |
| Proposal `PENDING` or `APPROVED` → `CANCELLED` | System confirms material change or payment suppression before execution | Invalidate stale approval; no dispatch. |
| Proposal `APPROVED` → `EXECUTED`, `FAILED`, or `UNCONFIRMED` | System completes execution or obtains its provider outcome | Audit outcome; for email, `EXECUTED` means provider accepted it for sending, not confirmed inbox delivery. |
| Offer created `PUBLISHED`; `PUBLISHED` → `SUPERSEDED` | Owner publishes an offer or a replacement before acceptance | Share published terms; prevent acceptance of prior versions. |
| Offer `PUBLISHED` → `ACCEPTED` | Public link holder accepts current version | Store accepted version and create at most one project. |
| Cost created `PLANNED`; `PLANNED` → `PAID` | Owner logs a cost and later records external payment | Update the projected costs and available funds. |

Proposal execution outcomes are terminal for that approval. A fresh evaluation may propose settlement again after a skip if verified evidence is still awaiting review. A skipped reminder is not sent by the skipped action. Account activation is part of provisioning only for the MVP; there is no account-admin state flow.

## 7. Entities (conceptual)

| Entity | Purpose and key attributes | Relationship / delete behavior |
|---|---|---|
| User | Provisioned freelancer identity, email, credentials, account/session metadata | One owned workspace; restrict deletion while linked. |
| Workspace | Business display name, owner and private data boundary | One owner; many scoped records; restrict removal with dependents. |
| Client | Display name and email | One workspace; many projects, invoices, notes and P1 offers; restrict for history. |
| Project | Agreed project label and billing plan | One workspace and client; one or more milestones; optional accepted offer; restrict for history. |
| Milestone | Amount, readiness trigger and its date or progress confirmation, and agreed invoice due date if available | One project; zero or one invoice; restrict if referenced. |
| Invoice | Public reference, share credential, customer-facing fields, amount, due date and state | One client, optional milestone, zero or one accepted payment record; restrict for financial history. |
| Payment Promise | Promised date, note and owner attribution | One client and relevant invoice; restrict for proposal traceability. |
| Payment | Exact amount, source, detected/recorded state, reference and confirmation facts | One invoice; restrict for financial history. |
| Payment Event | Provider event identity, correlation and reconciliation result | May match an invoice/payment; immutable evidence; restrict linked deletion. |
| Proposal | Type, target, facts, review version, status and outcome | One workspace and action target; optional approver; restrict to preserve approval trail. |
| Audit Event | Action/revision, actor, time and outcome | One workspace; linked proposal when relevant; restrict linked deletion. |
| Offer Version (P1) | Public link, version, immutable published terms and acceptance | One workspace and client; zero or one resulting project; restrict for accepted terms. |
| Project Cost (P1) | Positive amount, description, due date and planned/paid status | One project; restrict for cost history. |

## 8. Non-functional

- Authentication and request protections follow `nest-auth-and-security`; use the web BFF boundary in the brief. The public invoice/offer links are document-scoped credentials, not login credentials. Do not expose link credentials or private facts in telemetry.
- Paginate private lists and the action queue. Provide filters relevant to the listed record type at specification time.
- Prioritize rate limits for login, public link lookups/acceptance, check requests, approval/email and webhook ingestion. Validate deployment ingress before setting proxy hops; with provisional `0`, NestJS sees proxy requests under the proxy IP.
- No upload/file limits or realtime guarantees in scope. On reload, views must reflect persisted state.
- Audit approvals, callback reconciliation and failed or unconfirmed dispatches while keeping provider credentials, session secrets and raw private notes out of operational logs. Use synthetic data, a dummy inbox and clear test-mode labels. If the demo uses local payment simulation, label it and keep it separate from trusted provider callbacks.

## 9. Edge cases and abuse cases

| Case | Required behavior |
|---|---|
| Owner issues manually while an issuance proposal is pending | At most one milestone invoice; old approval cannot issue or send for it. |
| Two owners or records are mixed in one request; link token guessed or substituted | Reject cross-workspace relations; public link can resolve only its exact document. |
| Duplicate approval, callback replay, or simultaneous transfer and callback | No duplicate invoice, email or receipt. Retain a late conflicting payment event for reconciliation without increasing recorded income. |
| Approval races a verified payment | Cancel an unsent reminder or issuance email when payment commits before handoff starts. Do not claim to undo a submission already started. |
| Edited text, changed recipient, or changed eligibility after review | Old proposal version cannot send. A valid version and current facts are required. |
| Provider responds with rejection, times out, or delivery cannot be verified | Show failed or unconfirmed as applicable. Repeated approval cannot serve as retry. |
| Privileged fields submitted or client notes contain instructions | Reject unauthorized fields; treat notes as facts to interpret, never as authority to perform an action. |

## 10. Out of scope and open questions

**Out of scope:** Self-registration, password-reset OTP, social login, refresh tokens, admin/team UI, multi-workspace UI, partial payments within an invoice, uploads, WebSocket, recurring billing, income calendar, public work acceptance, change orders, bank CSV upload, production QRIS onboarding, custody, full accounting and payment of project costs through Tagihin.

**Open for specification and demo:** Validate Xendit test QRIS creation, callback and expiry in the demo account; confirm actual ingress for the BFF and callback; select the LLM and P1 check cadence if enabled.

## 11. Traceability table

| Feature | Business rules | Planned module(s) |
|---|---|---|
| F-AUTH-1 | BR-1 | `src/auth/`, `src/workspaces/` |
| F-WORK-1 | BR-2, BR-19 | `src/workspaces/`, `src/clients/` |
| F-WORK-2 | BR-2–BR-4, BR-19 | `src/projects/`, `src/milestones/`, `src/payment-promises/` |
| F-INV-1 | BR-2, BR-4–BR-5, BR-19 | `src/invoices/`, `src/milestones/` |
| F-INV-2 | BR-6, BR-8 | `src/invoices/` |
| F-PAY-1 | BR-7–BR-9 | `src/payments/`, `src/proposals/` |
| F-PAY-2 | BR-2, BR-8–BR-9 | `src/payments/` |
| F-AGENT-1 | BR-2–BR-4, BR-11, BR-14, BR-18 | `src/agent-checks/`, `src/proposals/` |
| F-AGENT-2 | BR-2, BR-5, BR-8, BR-11–BR-14 | `src/proposals/`, `src/invoices/` |
| F-AGENT-3 | BR-2, BR-9–BR-12, BR-14 | `src/proposals/`, `src/payments/` |
| F-AGENT-4 | BR-2, BR-13–BR-14, BR-19 | `src/audit-events/`, `src/proposals/` |
| F-SUM-1 | BR-2, BR-15 | `src/income-summaries/`, `src/action-queues/` |
| F-OFFER-1 | BR-2, BR-16, BR-19 | `src/offers/`, `src/projects/` |
| F-COST-1 | BR-2, BR-17, BR-19 | `src/project-costs/`, `src/agent-checks/` |
| F-AGENT-5 | BR-11, BR-14, BR-18 | `src/agent-checks/`, `src/proposals/` |

**Assumptions for review:** Whole-rupiah amounts and WIB business dates; a client email is required for the demo email flow; reminders start after the due date; no dedicated resend action. Password change and sign-out-everywhere follow the kit's core auth. P1 starts only once the P0 demo is stable.
