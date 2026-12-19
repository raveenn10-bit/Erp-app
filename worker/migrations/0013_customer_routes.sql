-- Customer routes / areas (Colombo, Galle, Matara …). Additive only: new table + nullable columns.
-- invoices.area_id / area_name keep the route the bill was made under, even if the shop moves later.
CREATE TABLE sales_areas(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN(0,1)),
  created_by TEXT,
  created_at TEXT NOT NULL
);
ALTER TABLE customers ADD COLUMN area_id TEXT REFERENCES sales_areas(id);
ALTER TABLE invoices ADD COLUMN area_id TEXT;
ALTER TABLE invoices ADD COLUMN area_name TEXT;
CREATE INDEX customers_area ON customers(area_id);
CREATE INDEX invoices_area ON invoices(area_id, created_at);
