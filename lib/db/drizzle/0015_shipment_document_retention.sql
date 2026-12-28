CREATE TABLE IF NOT EXISTS shipment_document_retention (
  business_id text PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
  days integer NOT NULL CHECK (days BETWEEN 1 AND 90)
);
