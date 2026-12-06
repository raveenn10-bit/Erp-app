-- POS / catalog / Special Customers upgrade. Additive only: new columns with safe
-- defaults and new tables. Existing rows keep their current behaviour
-- (stock multiplier 1, prices configured, not special).

-- Product details
ALTER TABLE products ADD COLUMN brand TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN product_type TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN packaging TEXT NOT NULL DEFAULT '';
ALTER TABLE products ADD COLUMN image_url TEXT;

-- Case ↔ packet stock: 1 billed unit deducts stock_multiplier stock units (catering = 10).
ALTER TABLE product_variants ADD COLUMN stock_multiplier INTEGER NOT NULL DEFAULT 1 CHECK(stock_multiplier BETWEEN 1 AND 1000);
-- Price configured flags: 0 = "Price not set" (cents column then holds 0 and must not be billed).
ALTER TABLE product_variants ADD COLUMN retail_set INTEGER NOT NULL DEFAULT 1 CHECK(retail_set IN(0,1));
ALTER TABLE product_variants ADD COLUMN wholesale_set INTEGER NOT NULL DEFAULT 1 CHECK(wholesale_set IN(0,1));

-- Historical multiplier used on each invoice line (returns / reports use this, not today's value).
ALTER TABLE invoice_items ADD COLUMN stock_multiplier INTEGER NOT NULL DEFAULT 1 CHECK(stock_multiplier >= 1);

-- Special Customers
CREATE TABLE pricing_packages(
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN(0,1)),
  active INTEGER NOT NULL DEFAULT 1 CHECK(active IN(0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE pricing_package_prices(
  package_id TEXT NOT NULL REFERENCES pricing_packages(id),
  variant_id TEXT NOT NULL REFERENCES product_variants(id),
  price_cents INTEGER NOT NULL CHECK(price_cents >= 0),
  PRIMARY KEY(package_id, variant_id)
);
ALTER TABLE customers ADD COLUMN is_special INTEGER NOT NULL DEFAULT 0 CHECK(is_special IN(0,1));
ALTER TABLE customers ADD COLUMN pricing_package_id TEXT REFERENCES pricing_packages(id);
ALTER TABLE customers ADD COLUMN special_discount_type TEXT NOT NULL DEFAULT 'none' CHECK(special_discount_type IN('none','percent','fixed'));
ALTER TABLE customers ADD COLUMN special_discount_value INTEGER NOT NULL DEFAULT 0 CHECK(special_discount_value >= 0);
ALTER TABLE customers ADD COLUMN allow_full_credit INTEGER CHECK(allow_full_credit IS NULL OR allow_full_credit IN(0,1));

-- What was applied on the invoice (kept even if the customer/package changes later).
ALTER TABLE invoices ADD COLUMN special_customer INTEGER NOT NULL DEFAULT 0 CHECK(special_customer IN(0,1));
ALTER TABLE invoices ADD COLUMN pricing_package_name TEXT NOT NULL DEFAULT '';

-- Default categories (names are editable later).
INSERT OR IGNORE INTO categories(id,name) VALUES
 ('cat-nug-teabags','Nugathalawa Tea Bags'),('cat-pus-teabags','Pussellawa Tea Bags'),('cat-bopf','BOPF Tea'),
 ('cat-milk','Milk Tea'),('cat-premium','Special Premium Tea'),('cat-black','Black Tea'),('cat-vanilla','Vanilla Tea'),
 ('cat-bulk','Bulk Tea'),('cat-plain','Plain Tea');

-- Product photos uploaded by admins (served publicly at /view/product-image/:productId).
CREATE TABLE product_images(
  product_id TEXT PRIMARY KEY REFERENCES products(id),
  mime TEXT NOT NULL CHECK(mime IN('image/webp','image/jpeg','image/png')),
  data_base64 TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
