CREATE TABLE IF NOT EXISTS quotation_invoice_settings (
  business_id text PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
  timing text NOT NULL CHECK (timing IN ('acceptance', 'arrival'))
);

CREATE TABLE IF NOT EXISTS arrival_invoice_jobs (
  invoice_id text PRIMARY KEY REFERENCES invoices(id) ON DELETE CASCADE,
  recipient text NOT NULL,
  issue_at timestamptz,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0
);
