# Freightics inbound RFQ email

SES stores original mail in a private S3 bucket and publishes receipt metadata to SNS. SQS buffers processing, and Lambda submits plain-text enquiries to Freightics using the SMTP envelope recipient. The database transaction deduplicates by SES message ID and recipient.

## Workspace inbox rollout

New workspace signup allocates the inbox in the same transaction as workspace creation. Apply `lib/db/drizzle/0014_rfq_inbox_backfill.sql` to allocate one inbox for every existing workspace that does not yet have one. It is safe to rerun and preserves current addresses. Ensure migration 0013 has successfully installed the unique workspace index first. The database test is `psql -v ON_ERROR_STOP=1 -f lib/db/tests/rfq_inbox_backfill.sql` against a disposable PostgreSQL database. After deployment, verify no workspace lacks an inbox, open **Settings → RFQ Inbox** in an existing and a newly created workspace, confirm the address matches Quotations → RFQ integrations, and send a test enquiry to each. Verify that each appears only in its intended workspace. Forwarding from a business mailbox or website remains a one-time business-side action; no tenant-specific AWS credentials or DNS setup is required.

## Activation

1. Apply migrations 0012, 0013 and 0014 before rolling out the API (on PostgreSQL 13+). Configure a random secret of at least 32 characters as RFQ_INGEST_SECRET on the API. Store the same value as a plain secret string in Cape Town Secrets Manager. Pass its ARN to the deployment script.
2. Verify inbound.freightics.olyxee.com as an SES domain identity in af-south-1. Publish the records SES provides for that identity. Prepare a regional S3 artifact bucket and inspect the currently active receipt rule set and any overlapping rules. If none exists, create a dedicated inactive rule set (for example `freightics-inbound`). Do not replace or activate an existing rule set without reviewing its rules.
3. Run deploy.ps1 with the inspected receipt rule set, the artifact bucket, the secret ARN and the HTTPS URL ending in /api/internal/rfq-email. Review and execute the resulting change set. It adds a single disabled rule. Existing rule set activation and existing company MX records remain under operator control. If no ruleset was previously active, activate the new dedicated set only after reviewing its contents, keeping the rule disabled until API readiness is confirmed.
4. Verify the disabled rule uses the dedicated domain. Enable just this rule in the SES console, then publish MX priority 10 for inbound.freightics.olyxee.com pointing to inbound-smtp.af-south-1.amazonaws.com. Forward a test email and check the target workspace.
5. Check CloudWatch queue-age and dead-letter alarms. Inspect the affected delivery privately and use SQS DLQ redrive after resolving a processing problem. Retries after a committed request reuse the original RFQ.

Run the deployment script from PowerShell 7. The artifact bucket must already exist in Cape Town. Use a Secrets Manager ARN for a plaintext secret containing the exact API ingestion secret.

```powershell
aws ses describe-active-receipt-rule-set --region af-south-1
aws cloudformation validate-template --region af-south-1 --template-body file://infra/rfq-email/template.json
./infra/rfq-email/deploy.ps1 -Stack freightics-rfq -ReceiptRuleSet <active-rule-set> -ArtifactBucket <regional-artifact-bucket> -SecretArn <secret-arn> -IngestUrl https://freightics.olyxee.com/api/internal/rfq-email
aws cloudformation execute-change-set --region af-south-1 --stack-name freightics-rfq --change-set-name <reviewed-change-set>
```

Set RFQ_MAIL_BUCKET to the stack's MailBucket output. Give the API execution identity only s3:GetObject, s3:GetObjectVersion and s3:GetObjectTagging on that bucket's attachments prefix. Configure the AWS SDK credential chain through the deployment platform. For production attachment delivery, confirm GuardDuty Malware Protection reports an active plan, verify one clean attachment can be downloaded, and verify an unscanned attachment is blocked. For a Free Plan ingestion-only pilot, run the deployment script with `-DisableGuardDuty`; the scan role and plan are omitted. Incoming messages and permitted attachment files are still stored privately, but attachment downloads remain fail-closed until an authorized clean GuardDuty verdict is present. Do not treat the pilot as production-ready for attachment delivery.

PDF, PNG and JPEG attachments are checked against declared MIME type and file signature. The worker accepts at most ten attachments of up to 5 MiB each. When enabled, GuardDuty scans the extracted objects and tags the results. Staff downloads require authenticated workspace access and a clean result. Forwarded mail requires manual customer identification from the original message.

To pause receipt run `./infra/rfq-email/rollback.ps1 -ReceiptRuleSet <active-rule-set> -Stack freightics-rfq`. Keep storage and queues available during recovery. Raw mail and extracted attachments expire according to RetentionDays.

- [AWS SES regional endpoints](https://docs.aws.amazon.com/general/latest/gr/ses.html)
- [SES regional receiving requirements](https://docs.aws.amazon.com/ses/latest/dg/regions.html)
