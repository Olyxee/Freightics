import email.policy
import json
import logging
import os
import re
from botocore.exceptions import ClientError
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

def attachments(message, bucket, message_id):
    allowed = {
        ".pdf": ("application/pdf", b"%PDF-"),
        ".png": ("image/png", b"\x89PNG\r\n\x1a\n"),
        ".jpg": ("image/jpeg", b"\xff\xd8\xff"),
        ".jpeg": ("image/jpeg", b"\xff\xd8\xff"),
    }
    result = []
    for index, part in enumerate(message.walk()):
        name = part.get_filename()
        if not name or part.is_multipart():
            continue
        name = re.sub(r"[^a-zA-Z0-9._ -]", "_", name)[-120:]
        spec = allowed.get(os.path.splitext(name)[1].lower())
        if not spec or part.get_content_type() != spec[0]:
            continue
        data = part.get_payload(decode=True)
        if part.defects or not data or len(data) > 5 * 1024 * 1024 or not data.startswith(spec[1]):
            continue
        key = f"attachments/{message_id}/{index}"
        try:
            s3.put_object(Bucket=bucket, Key=key, Body=data, ContentType=spec[0], IfNoneMatch="*")
        except ClientError as exc:
            if exc.response["ResponseMetadata"]["HTTPStatusCode"] != 412:
                raise
        result.append({"name": name, "contentType": spec[0], "storageKey": key})
        if len(result) == 10:
            break
    return result


def contact_details(message, body):
    forwarded = bool(re.match(r"^\s*(fw|fwd)\s*:", str(message["Subject"] or ""), re.I)
                     or re.search(r"forwarded message|original message|^From:\s*.+\n(?:Sent|Date):",
                                  body, re.I | re.M)
                     or any(part.get_content_type() == "message/rfc822" for part in message.walk()))
    if forwarded:
        return {"forwarded": True}
    sender = getattr(message["From"], "addresses", ())
    details = {}
    if len(sender) == 1:
        details.update(email=sender[0].addr_spec, name=sender[0].display_name[:300])
    for field, label in [("phone", r"phone|tel|mobile"), ("companyName", r"company|organisation|organization")]:
        match = re.search(rf"^(?:{label})\s*:\s*([^\r\n]+)", body, re.I | re.M)
        if match:
            details[field] = match[1].strip()[:200]
    return details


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
    files = attachments(message, bucket, message_id)
    secret = secrets.get_secret_value(SecretId=os.environ["INGEST_SECRET_ARN"])["SecretString"]
    for recipient in sorted({value.lower() for value in receipt["recipients"]}):
        if not recipient.lower().endswith("@" + os.environ["INBOUND_DOMAIN"]):
            continue
        payload = {
            "messageId": message_id,
            "recipient": recipient,
            "sender": event["mail"]["source"],
            "subject": str(message["Subject"] or "")[:300],
            "body": body,
            "attachments": files,
            "contact": contact_details(message, body),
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
