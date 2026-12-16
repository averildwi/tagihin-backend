# Project Brief — Tagihin

**Status:** Brief decisions confirmed; formal PRD pending review.
**Source:** Tagihin PRD v0.2 (brainstorming draft).

## Idea

Tagihin helps Indonesian digital freelancers track project income from agreed terms to settlement. It supports one-off invoices and milestone billing for the same client, and shows which payments are recorded, detected but awaiting review, outstanding, or not yet billable. The agent prepares actions with reasons; the freelancer reviews them and keeps control of client communications and agent-proposed settlement.

## Roles (app-wide)

| Actor | Who | Can do (rough) |
|---|---|---|
| Freelancer (`FREELANCER`) | Signed-in owner of one workspace; demo account provisioned in advance. | Manage owned clients, projects, milestones, and invoices; review and approve actions; record manually checked transfers. |
| Client | Public-link visitor (no account) | View the linked invoice and payment instructions; approve the linked offer if P1 is included. No access to internal data. |
| Agent / payment provider | System actors, not app-wide user roles | The agent reads workspace context and prepares proposals. A trusted provider callback can register payment evidence. Neither can approve a proposal on behalf of the freelancer. |

No additional internal or per-resource roles in MVP.

## Decisions the skills force us to settle

| Decision | Confirmed or pending |
|---|---|
| Backend baseline | NestJS + Prisma, from the selected prompt-kit workflow. |
| ID type | UUID. |
| Database | PostgreSQL. |
| Module format | ESM. |
| Email verification (OTP) | No. Login uses email/password for pre-provisioned demo accounts. |
| Google login | No. |
| Refresh tokens | No. |
| Production reverse-proxy hops | `0` provisionally; confirm BFF and provider callback ingress before deployment. Until configured for the actual topology, NestJS rate limits proxy traffic per proxy IP. |
| Soft-delete entities | None. No delete flow in MVP. |
| Per-resource roles | None; workspace ownership still applies. Team access is on the roadmap. |
| File upload | No. |
| Realtime / WebSocket | No. |
| Payment / webhook | Yes: dynamic QRIS with Xendit test mode and a public callback; manual recording for bank transfers checked by the freelancer. Duplicate events must not double-count. Mismatched amount/reference must not establish full verified payment. |
| Agent email | Resend, only after explicit approval; WhatsApp link sharing is manual. |

## Frontend

Next.js web app with a BFF: the browser talks to Next.js, which calls NestJS for app requests. Xendit callbacks reach NestJS without going through the BFF.

## Scope and product decisions

- **P0:** One workspace on login, clients, projects and milestones, one-off or per-milestone invoices, public invoice links, Xendit test payments and manual transfers, reviewed agent proposals, audit, and an income summary/action queue.
- **P1 after P0 is stable:** Public offers that create a project from the accepted version, direct project cost planning, and scheduled checks that prepare proposals without sending automatically.
- **Payment states:** One full payment per invoice. Fully verified detected payment cancels pending reminders immediately; agent-proposed settlement requires freelancer review. Partial or excess amounts do not establish full verified payment.
- **Milestone billing approval:** Approval of an agent's issuance proposal covers both issuing the invoice and sending the reviewed email. Manual invoice creation and link sharing remain available.

## Out of scope (v1)

- Recurring invoices, income calendar, public work acceptance, change orders, bank CSV import, multi-workspace UI, team access, and production QRIS merchant onboarding.
- Internal wallet or custody, full accounting, and paying project costs through Tagihin.

## Deadline / constraints

- Tech League 2026 — Software Development, theme: *Agentic Era: Human-AI Collaboration in the Digital Economy*. Submission: 6 January 2027, 23:59 WIB.
- Demo with synthetic data and clearly labelled sandbox payments; use a labelled local simulation if provider callbacks are unavailable. Dependencies: Xendit test access, public callback, verified Resend domain, dummy inbox, and LLM quota.
- Prioritize the P0 demo: blocked milestone → confirmed progress → reviewed invoice/email → detected payment suppresses pending reminder → reviewed settlement. Keep manual invoicing and manual payment recording usable if the agent fails.
- Market validation has not run. Test with approximately five freelancers and compare time and accuracy when deciding the next billing action against their usual workflow.
