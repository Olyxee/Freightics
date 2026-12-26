import email.policy
import json
import logging
import os
import re
from email.parser import BytesParser
from urllib.request import HTTPRedirectHandler, Request, build_opener

import boto3

s3 = boto3.client("s3")
secrets = boto3.client("secretsmanager")
log = logging.getLogger()
log.setLevel(logging.INFO)


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


http = build_opener(NoRedirects())


def process(record):
    event = json.loads(record["body"])
    receipt = event["receipt"]
    if any(receipt.get(name, {}).get("status") != "PASS"
           for name in ("spamVerdict", "virusVerdict")):
        log.info("event=message_quarantined reason=ses_verdict")
        return
    message_id = event["mail"]["messageId"]
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,200}", message_id):
        raise ValueError("Invalid message ID")
    bucket = os.environ["MAIL_BUCKET"]
    raw = s3.get_object(Bucket=bucket, Key="raw/" + message_id)["Body"].read(40 * 1024 * 1024 + 1)
    if len(raw) > 40 * 1024 * 1024:
        raise ValueError("Message exceeds processing limit")
    message = BytesParser(policy=email.policy.default).parsebytes(raw)
    if message.defects:
        raise ValueError("Malformed message")
    plain = message.get_body(preferencelist=("plain",))
    body = plain.get_content()[:100000] if plain else ""
    secret = secrets.get_secret_value(SecretId=os.environ["INGEST_SECRET_ARN"])["SecretString"]
    for recipient in set(receipt["recipients"]):
        if not recipient.lower().endswith("@" + os.environ["INBOUND_DOMAIN"]):
            continue
        payload = {
            "messageId": message_id,
            "recipient": recipient,
            "sender": event["mail"]["source"],
            "subject": str(message["Subject"] or "")[:300],
            "body": body,
        }
        request = Request(os.environ["INGEST_URL"], data=json.dumps(payload).encode(),
                          headers={"Content-Type": "application/json", "Authorization": "Bearer " + secret})
        with http.open(request, timeout=10) as response:
            if response.status != 204:
                raise RuntimeError("Unexpected ingest response")


def handler(event, context):
    failures = []
    for record in event["Records"]:
        try:
            process(record)
        except Exception as exc:
            log.error("event=rfq_ingest_failed error_type=%s", type(exc).__name__)
            failures.append({"itemIdentifier": record["messageId"]})
    return {"batchItemFailures": failures}
