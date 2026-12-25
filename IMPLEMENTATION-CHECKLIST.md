# RFQ-to-payment implementation checkpoint

Completion means the entire authorised internal workflow is implemented and verified. External service activation is deferred; no live payments or production infrastructure deployment is authorised by this checkpoint.

## Current evidence

- Reused the existing customer creation dialog within RFQ review. Incoming contact/company/address fields prefill the form; a newly created customer is selected for explicit link confirmation. Typecheck session 65356 is pending; session 58527 also remains uncollected/running.

- RFQs without quotations now appear in the quotation UI. Review loads backend matches and conflicts, provides directory search, and requires confirmation before linking. Successful linking opens the quotation editor using the original RFQ ID. Frontend typecheck session 58527 requires result collection.

- Added admin-gated RFQ/customer linking with explicit confirmation, transactional audit and rejection of reassignment after quotations exist. UI hookup is still pending.
- Added archival API/UI that retains history, revokes access tokens and restricts eligible statuses. Archival-specific tests remain pending.
- New quotation creation now inserts its RFQ in the same transaction; retry idempotency remains pending.
- Quotation boundary test suite includes invalid input, customer-not-found, disabled delivery and explicit link confirmation. Latest run must be collected before claiming success.

- Quotation UI, draft update/detail APIs, and initial editor save/load wiring exist.
- API build passed after expiry validation and atomic decision/history changes.
- These builds do not establish end-to-end correctness.
- Frontend typecheck session 11113 identified unreachable UI errors; those blocks were removed and subsequent typecheck session 87332 passed.
- Shipment detail edits now travel in quotation revision snapshots and are restored by the detail API/editor. This needs persistence integration tests.
- Existing unrelated changes and runtime logs must be preserved.

## Next unfinished task

Finish atomic new quotation creation and add persistence integration tests. Verify saving a new quotation and reopening it, editing charges and shipment details, concurrent-save rejection, tenant boundaries, permissions, and recovery after a failed save. Current new-quotation save creates the RFQ separately from the quotation, so retries can create orphan RFQs. Resolve this before declaring persistence complete.

## Checklist

- [ ] Inspect repository instructions, existing services, schemas, tests and deployment configuration.
- [ ] Atomic, idempotent draft creation; saved line items, shipment details, terms and version history.
- [ ] Connect editor loading/saving with error handling and role-appropriate actions.
- [ ] Actual RFQ source display; RFQs without quotations visible in inbox.
- [ ] Customer registration for business/individuals; billing completeness checks.
- [ ] Tenant-scoped matching, duplicate prevention, conflict review, authorised linking and audit records.
- [ ] Permission-controlled archival/deletion with retention and working UI.
- [ ] Public quotation page with branded itemised details and version-specific expiring access.
- [ ] Acceptance/revision/decline flow with transactional history and replay protection.
- [ ] Idempotent accepted-quotation conversion using existing shipment functionality.
- [ ] Draft invoice creation, billing readiness and operator notifications; no invented shipment details.
- [ ] Preserve manual payments and physical shipment milestones as independent workflows.
- [ ] Separate freight invoice payment module, partial payments, deposits, balances and refund accounting.
- [ ] Paystack sandbox adapter, settlement verification gates and idempotent reconciliation; live collection disabled.
- [ ] Owner-only payment settings, merchant status and onboarding UI.
- [ ] Subscription entitlements, Business R399, existing subscriber terms preserved.
- [ ] Central AWS infrastructure definitions; verify SES receiving region support before choosing resources.
- [ ] Secure inbound provisioning, routing, email storage, queues, retries, DLQ and attachment validation.
- [ ] Email parsing and conversation linking; ambiguous acceptance requires review.
- [ ] Customer-facing Quotation Inbox forwarding setup and verification UI.
- [ ] Resend outbound delivery adapter per latest specification, with truthful pending/failure states.
- [ ] Workspace provisioning: owner, unique inbox/public link, numbering, preferences and entitlements.
- [ ] Terminology audit without changing API contracts unnecessarily.
- [ ] Automated unit, integration and workflow tests; resolve regressions.
- [ ] Collect successful build/typecheck results; verify UI and startup.
- [ ] Document environment, DNS, AWS deployment and merchant activation steps.
- [ ] Final evidence-based implementation report separating verified work from external activation.

## Known limitations

Customer matching is currently simplistic. The quotation editor has provisional state and does not constitute a complete persisted workflow. The send endpoint intentionally returns unavailable rather than claiming email was queued. The acceptance endpoint does not yet convert to shipments/invoices. SES integrations UI is descriptive only; latest specification requests Resend for outbound delivery and SES for inbound ingestion. Never expose credentials or repeat secrets from earlier conversation output.
