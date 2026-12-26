# Freightics inbound RFQ email

SES stores original mail in a private S3 bucket and publishes receipt metadata to SNS. SQS buffers processing, and Lambda submits plain-text enquiries to Freightics using the SMTP envelope recipient. The database transaction deduplicates by SES message ID and recipient.

## Activation

1. Apply migrations 0012 and 0013 before rolling out the API. Configure a random secret of at least 32 characters as RFQ_INGEST_SECRET on the API. Store the same value as a plain secret string in Cape Town Secrets Manager. Pass its ARN to the deployment script.
2. Verify inbound.freightics.olyxee.com as an SES domain identity in af-south-1. Publish the records SES provides for that identity. Prepare a regional S3 artifact bucket and inspect the currently active receipt rule set and any overlapping rules.
3. Run deploy.ps1 with the inspected receipt rule set, the artifact bucket, the secret ARN and the HTTPS URL ending in /api/internal/rfq-email. Review and execute the resulting change set. It adds a single disabled rule. Existing rule set activation and existing company MX records remain under operator control.
4. Verify the disabled rule uses the dedicated domain. Enable just this rule in the SES console, then publish MX priority 10 for inbound.freightics.olyxee.com pointing to inbound-smtp.af-south-1.amazonaws.com. Forward a test email and check the target workspace.
5. Check CloudWatch queue-age and dead-letter alarms. Inspect the affected delivery privately and use SQS DLQ redrive after resolving a processing problem. Retries after a committed request reuse the original RFQ.

Disable only the dedicated receipt rule to pause new processing. Keep the storage and queues available during recovery. Raw mail expires according to RetentionDays. Attachments remain in the raw message and this revision does not expose them to staff.

- [AWS SES regional endpoints](https://docs.aws.amazon.com/general/latest/gr/ses.html)
- [SES regional receiving requirements](https://docs.aws.amazon.com/ses/latest/dg/regions.html)
