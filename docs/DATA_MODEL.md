# Tagihin — Data model

Draft for stage 03. Source: [PRD](PRD.md) and [Project Brief](PROJECT_BRIEF.md). PostgreSQL, UUID, Prisma 7, ESM. Sections marked P1 are design targets to migrate only after P0 is stable. This is a schema draft, not an applied migration.

```prisma
generator client {
  provider     = "prisma-client"
  output       = "../generated/prisma"
  moduleFormat = "esm"
}

datasource db {
  provider = "postgresql"
}

enum Role {
  FREELANCER
}

enum MilestoneTrigger {
  DATE
  PROGRESS
}

enum InvoiceStatus {
  OPEN
  PAYMENT_REVIEW
  PAID
}

enum PaymentSource {
  XENDIT_TEST
  MANUAL_TRANSFER
}

enum PaymentStatus {
  DETECTED
  RECORDED
}

enum PaymentEventResult {
  DEFERRED
  MATCHED
  MISMATCHED
  UNMATCHED
  IGNORED
  RECONCILIATION_REQUIRED
}

enum QrStatus {
  CREATING
  ACTIVE
  EXPIRED
  UNAVAILABLE
  UNCONFIRMED
}

enum ProposalType {
  ISSUE_INVOICE
  SEND_REMINDER
  SETTLE_PAYMENT
  WAIT
  NEEDS_CONTEXT
}

enum ProposalStatus {
  ADVISORY
  PENDING
  APPROVED
  SKIPPED
  CANCELLED
  EXECUTED
  FAILED
  UNCONFIRMED
}

enum OfferStatus {
  PUBLISHED
  ACCEPTED
  SUPERSEDED
}

enum CostStatus {
  PLANNED
  PAID
}

model User {
  id              String    @id @default(uuid()) @db.Uuid
  email           String    @unique
  passwordHash    String?
  role            Role
  isActive        Boolean   @default(true)
  emailVerifiedAt DateTime?
  tokenVersion    Int       @default(0)
  createdAt       DateTime  @default(now())
  updatedAt       DateTime  @updatedAt
  workspace       Workspace?
  auditEvents     AuditEvent[]
  approvals       Proposal[]
  recordedPayments Payment[]

  @@map("users")
}

model Workspace {
  id          String   @id @default(uuid()) @db.Uuid
  ownerId     String   @unique @db.Uuid
  displayName String
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  owner       User     @relation(fields: [ownerId], references: [id], onDelete: Restrict)
  clients     Client[]
  proposals   Proposal[]
  auditEvents AuditEvent[]

  @@map("workspaces")
}

model Client {
  id           String   @id @default(uuid()) @db.Uuid
  workspaceId  String   @db.Uuid
  displayName  String
  email        String
  createdAt    DateTime @default(now())
  updatedAt    DateTime @updatedAt
  workspace    Workspace @relation(fields: [workspaceId], references: [id], onDelete: Restrict)
  projects     Project[]
  invoices     Invoice[]
  offers       OfferVersion[]

  @@index([workspaceId, createdAt, id])
  @@map("clients")
}

model Project {
  id            String   @id @default(uuid()) @db.Uuid
  clientId      String   @db.Uuid
  offerVersionId String? @unique @db.Uuid
  title         String
  createdAt     DateTime @default(now())
  updatedAt     DateTime @updatedAt
  client        Client @relation(fields: [clientId], references: [id], onDelete: Restrict)
  offerVersion  OfferVersion? @relation(fields: [offerVersionId], references: [id], onDelete: Restrict)
  milestones    Milestone[]
  costs         ProjectCost[]

  @@index([clientId, createdAt, id])
  @@map("projects")
}

model Milestone {
  id                 String @id @default(uuid()) @db.Uuid
  projectId          String @db.Uuid
  label              String
  amountIdr          BigInt
  trigger            MilestoneTrigger
  readyOn            DateTime? @db.Date
  progressCondition  String?
  progressConfirmedAt DateTime?
  agreedDueOn        DateTime? @db.Date
  createdAt          DateTime @default(now())
  updatedAt          DateTime @updatedAt
  project            Project @relation(fields: [projectId], references: [id], onDelete: Restrict)
  invoice            Invoice?
  proposals          Proposal[]

  @@index([projectId, createdAt, id])
  @@map("milestones")
}

model Invoice {
  id             String @id @default(uuid()) @db.Uuid
  clientId       String @db.Uuid
  milestoneId    String? @unique @db.Uuid
  reference      String @unique
  // Private storage of an opaque document credential; never log it.
  shareToken     String @unique
  issuerName     String
  clientName     String
  amountIdr      BigInt
  dueOn          DateTime @db.Date
  status         InvoiceStatus @default(OPEN)
  createdAt      DateTime @default(now())
  updatedAt      DateTime @updatedAt
  client         Client @relation(fields: [clientId], references: [id], onDelete: Restrict)
  milestone      Milestone? @relation(fields: [milestoneId], references: [id], onDelete: Restrict)
  payment        Payment?
  promises       PaymentPromise[]
  qrRequests     QrRequest[]
  proposals      Proposal[]

  @@index([clientId, status, dueOn, id])
  @@map("invoices")
}

model PaymentPromise {
  id          String @id @default(uuid()) @db.Uuid
  invoiceId   String @db.Uuid
  promisedOn  DateTime @db.Date
  note        String?
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  invoice     Invoice @relation(fields: [invoiceId], references: [id], onDelete: Restrict)

  @@index([invoiceId, createdAt, id])
  @@map("payment_promises")
}

model QrRequest {
  id                String @id @default(uuid()) @db.Uuid
  invoiceId         String @db.Uuid
  merchantReference String @unique
  providerRequestId String? @unique
  status            QrStatus
  qrString          String?
  expiresAt         DateTime?
  quarantinedAt     DateTime?
  createdAt         DateTime @default(now())
  updatedAt         DateTime @updatedAt
  invoice           Invoice @relation(fields: [invoiceId], references: [id], onDelete: Restrict)
  events            PaymentEvent[]

  @@index([invoiceId, createdAt, id])
  @@map("qr_requests")
}

model PaymentEvent {
  id                 String @id @default(uuid()) @db.Uuid
  qrRequestId        String? @db.Uuid
  eventType          String
  providerPaymentId  String
  providerRequestId  String
  merchantReference  String
  captureFingerprint String
  captureAmountIdr   BigInt?
  currency           String
  result             PaymentEventResult
  providerCreatedAt  DateTime
  verificationFacts  Json
  nextCheckAt        DateTime?
  verificationAttempts Int @default(0)
  verificationLeaseId String? @db.Uuid
  verificationLeaseUntil DateTime?
  createdAt          DateTime @default(now())
  updatedAt          DateTime @updatedAt
  qrRequest          QrRequest? @relation(fields: [qrRequestId], references: [id], onDelete: Restrict)
  payment            Payment?

  @@unique([eventType, providerPaymentId, captureFingerprint])
  @@index([providerRequestId, createdAt])
  @@index([result, nextCheckAt])
  @@map("payment_events")
}

model Payment {
  id                String @id @default(uuid()) @db.Uuid
  invoiceId         String @unique @db.Uuid
  eventId           String? @unique @db.Uuid
  providerPaymentId String? @unique
  recordedById      String? @db.Uuid
  source            PaymentSource
  status            PaymentStatus
  amountIdr         BigInt
  paidAt            DateTime
  recordedAt        DateTime?
  bankReference     String?
  createdAt         DateTime @default(now())
  updatedAt         DateTime @updatedAt
  invoice           Invoice @relation(fields: [invoiceId], references: [id], onDelete: Restrict)
  event             PaymentEvent? @relation(fields: [eventId], references: [id], onDelete: Restrict)
  recordedBy        User? @relation(fields: [recordedById], references: [id], onDelete: Restrict)

  @@map("payments")
}

model Proposal {
  id              String @id @default(uuid()) @db.Uuid
  workspaceId     String @db.Uuid
  milestoneId     String? @db.Uuid
  invoiceId       String? @db.Uuid
  approvedById    String? @db.Uuid
  approvedAt      DateTime?
  approvedVersion Int?
  currentVersion  Int @default(1)
  equivalenceKey  String
  type            ProposalType
  status          ProposalStatus
  dispatchClaimedAt DateTime?
  providerEmailId String? @unique
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt
  workspace       Workspace @relation(fields: [workspaceId], references: [id], onDelete: Restrict)
  milestone       Milestone? @relation(fields: [milestoneId], references: [id], onDelete: Restrict)
  invoice         Invoice? @relation(fields: [invoiceId], references: [id], onDelete: Restrict)
  approvedBy      User? @relation(fields: [approvedById], references: [id], onDelete: Restrict)
  revisions       ProposalRevision[]
  auditEvents     AuditEvent[]

  @@index([workspaceId, status, createdAt, id])
  @@map("proposals")
}

model ProposalRevision {
  id              String @id @default(uuid()) @db.Uuid
  proposalId      String @db.Uuid
  version         Int
  reason          String
  facts           Json
  eligibilityKey  String
  dueOn           DateTime? @db.Date
  recipientEmail  String?
  emailSubject    String?
  emailBody       String?
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt
  proposal        Proposal @relation(fields: [proposalId], references: [id], onDelete: Restrict)

  @@unique([proposalId, version])
  @@map("proposal_revisions")
}

model AuditEvent {
  id          String @id @default(uuid()) @db.Uuid
  workspaceId String @db.Uuid
  proposalId  String? @db.Uuid
  actorUserId String? @db.Uuid
  actorKind   String
  action      String
  version     Int?
  outcome     String?
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  workspace   Workspace @relation(fields: [workspaceId], references: [id], onDelete: Restrict)
  proposal    Proposal? @relation(fields: [proposalId], references: [id], onDelete: Restrict)
  actor       User? @relation(fields: [actorUserId], references: [id], onDelete: Restrict)

  @@index([workspaceId, createdAt, id])
  @@index([proposalId, createdAt, id])
  @@map("audit_events")
}

// P1
model OfferVersion {
  id              String @id @default(uuid()) @db.Uuid
  clientId        String @db.Uuid
  seriesId        String @db.Uuid
  version         Int
  shareToken      String @unique
  status          OfferStatus @default(PUBLISHED)
  title           String
  scope           String
  totalIdr        BigInt
  schedule        Json
  acceptedAt      DateTime?
  createdAt       DateTime @default(now())
  updatedAt       DateTime @updatedAt
  client          Client @relation(fields: [clientId], references: [id], onDelete: Restrict)
  project         Project?

  @@unique([seriesId, version])
  @@index([clientId, status, createdAt, id])
  @@map("offer_versions")
}

// P1
model ProjectCost {
  id          String @id @default(uuid()) @db.Uuid
  projectId   String @db.Uuid
  description String
  amountIdr   BigInt
  dueOn       DateTime @db.Date
  status      CostStatus @default(PLANNED)
  paidAt      DateTime?
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
  project     Project @relation(fields: [projectId], references: [id], onDelete: Restrict)

  @@index([projectId, status, dueOn, id])
  @@map("project_costs")
}
```

### Invariants and migration notes

- Provision `User` and `Workspace` together and never overwrite an existing password through provisioning. `emailVerifiedAt` is retained by the auth convention; no `OtpCode`, `UserIdentity` or refresh-token model.
- Derive ownership through `Workspace → Client → Project/Milestone` or `Client → Invoice`. Proposal and audit rows carry `workspaceId`; when creating cross-branch references, validate matching workspace and client in the same transaction. Actor IDs are server-assigned. Promise owner is inferred from the single-owner workspace and recorded in the audit event.
- Use PostgreSQL `BIGINT` for exact whole-rupiah values; serialize them as digit strings in HTTP and JSON snapshots. Validate positive amounts and consistent trigger fields. Date-only fields are calendar dates; comparing readiness, due dates, and promises uses the Asia/Jakarta business day. Derive milestone state from invoice existence, confirmation and the current business day, without a stored readiness enum.
- Enforce a single payment per invoice in the database. Conditional invoice state transitions, payment write, reminder cancellation and actionable settlement proposal are one transaction. A valid late capture stays an event with `RECONCILIATION_REQUIRED`, not a second `Payment`. Distinguish an identical normalized event replay from a materially different payload using a canonical fingerprint of decision fields, including sorted captures; one provider payment ID still maps to at most one accepted payment globally.
- Reserve at most one `CREATING`/`ACTIVE`/`UNCONFIRMED` QR attempt per invoice and one equivalent `PENDING`/`APPROVED` proposal per workspace using PostgreSQL partial unique indexes. For P1 also reserve one `PUBLISHED` row per offer series. Keep old provider references; invoice due date is not QR expiry. `verificationFacts` stores the normalized consumed fields needed to reprocess deferred callbacks, never the raw payload. `nextCheckAt` schedules retries without changing event identity.
- `ProposalRevision` is immutable after creation. Its facts are a validated array of typed evidence references; its eligibility key binds authoritative facts and the effective due date. The proposal's immutable equivalence key uses the agreed date or a missing-date sentinel, never the owner-entered revision date; a revision may fill or replace an owner-entered date without changing that key. Proposal responses derive `dueOnSource`/`dueOnEditable` from the milestone's agreed date and current revision, keeping locked agreed dates distinct from still-editable owner dates. Issuance revisions store the literal `{{shareUrl}}` placeholder in `emailBody`; handoff substitutes the linked invoice share URL only. Persist the dispatch claim and audit atomically with email approval. Serialize handoff and material state writes as specified in the API. Finalize by conditional update with audit; abandoned claims never replay.
- P1 `OfferVersion.schedule` is an immutable snapshot matching the public DTO. Acceptance copies its milestone definitions to a new project atomically. Omit P1 models and the `Client.offers`, `Project.offerVersionId`, `Project.offerVersion`, and `Project.costs` fields in the first migration.

### ER diagram

```text
User 1 ----- 0..1 Workspace 1 ----- * Client 1 ----- * Project 1 ----- * Milestone
                   |                  |                  |                    |
                   |                  |                  +-- * ProjectCost    +-- 0..1 Invoice
                   |                  +-- * OfferVersion ------ 0..1 Project        |
                   |                  +-- * Invoice --------------------------------+
                   |                                         |                    |
                   |                                         +-- * PaymentPromise |
                   |                                         +-- * QrRequest      +-- 0..1 Payment
                   |                                                  |                      |
                   |                                                  +-- * PaymentEvent ---+
                   +-- * Proposal 1 ----- * ProposalRevision
                   |       |  optional target: Invoice or Milestone
                   +-- * AuditEvent (optionally linked to Proposal)
```

### Delete behavior

| Entity                                           | onDelete choice          | Reason                                        |
| ------------------------------------------------ | ------------------------ | --------------------------------------------- |
| User, Workspace, Client                          | Restrict references      | Preserve attribution and tenant history.      |
| Project, Milestone, Invoice                      | Restrict references      | Preserve billing terms and issued amounts.    |
| PaymentPromise, QrRequest, PaymentEvent, Payment | Restrict parent deletion | Preserve payment and recommendation evidence. |
| Proposal, ProposalRevision, AuditEvent           | Restrict parent deletion | Preserve reviewed content and decision trail. |
| OfferVersion and ProjectCost (P1)                | Restrict references      | Preserve accepted agreement and cost records. |

There is no deletion endpoint or soft delete for any entity.
