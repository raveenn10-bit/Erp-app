-- Payment corrections keep history: a reversed payment is copied here (who, when, why)
-- before it is removed from payments, so the invoice balance is right and nothing is lost.
CREATE TABLE payment_reversals(
  id TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL UNIQUE,
  invoice_id TEXT NOT NULL REFERENCES invoices(id),
  amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
  method TEXT NOT NULL,
  received_by TEXT,
  received_at TEXT NOT NULL,
  reversed_by TEXT NOT NULL REFERENCES users(id),
  reason TEXT NOT NULL DEFAULT '',
  reversed_at TEXT NOT NULL
);
CREATE INDEX payment_reversals_invoice ON payment_reversals(invoice_id);
