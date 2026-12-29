CREATE TABLE IF NOT EXISTS quotation_validity_settings (
  business_id text PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
  days integer NOT NULL CHECK (days BETWEEN 1 AND 365)
);
