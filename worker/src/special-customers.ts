// Special Customers: pricing packages, per-customer discount / credit settings, credit policy.
import { Hono } from "hono";
import { z } from "zod";
import { audit, current, guard, now, permission, uuid, type Env } from "./security";
import { creditPolicy, DEFAULT_CREDIT_POLICY, discountPolicy } from "./distribution";

const routes = new Hono<Env>();
const safe = z.string().trim().min(1).max(120);
const specialFreeIssueRules = z.array(z.object({
  variantId: z.string().min(1).max(64),
  active: z.boolean(),
  tiers: z.array(z.object({ buy: z.number().int().min(1).max(100000), free: z.number().int().min(1).max(100000) })).max(8),
})).max(500);

routes.get("/pricing-packages", async (c) => {
  const denied = await guard(c, "customers.view");
  if (denied) return denied;
  const db = c.env.DB;
  const [packs, prices, usage] = await Promise.all([
    db.prepare("SELECT id,name,description,is_default,active,updated_at FROM pricing_packages ORDER BY active DESC,name").all<any>(),
    db.prepare("SELECT package_id,variant_id,price_cents FROM pricing_package_prices").all<any>(),
    db.prepare("SELECT pricing_package_id AS id,COUNT(*) AS n FROM customers WHERE is_special=1 AND active=1 GROUP BY pricing_package_id").all<any>(),
  ]);
  const used = new Map(usage.results.map((u: any) => [u.id, u.n]));
  return c.json(
    packs.results.map((p: any) => ({
      ...p,
      customers: used.get(p.id) || 0,
      prices: prices.results.filter((x: any) => x.package_id === p.id).map((x: any) => ({ variantId: x.variant_id, priceCents: x.price_cents })),
    })),
  );
});

routes.post("/pricing-packages", async (c) => {
  const p = current(c);
  if (!p.admin) return c.json({ error: "Admin only" }, 403);
  const parsed = z
    .object({
      id: z.string().max(64).optional(),
      name: safe,
      description: z.string().max(300).default(""),
      isDefault: z.boolean().default(false),
      active: z.boolean().default(true),
      prices: z.array(z.object({ variantId: z.string().min(1), priceCents: z.number().int().nonnegative() })).max(500),
    })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Check the package details" }, 400);
  const d = parsed.data,
    db = c.env.DB,
    id = d.id || uuid(),
    stamp = now();
  const statements: D1PreparedStatement[] = [];
  if (d.isDefault) statements.push(db.prepare("UPDATE pricing_packages SET is_default=0 WHERE id<>?").bind(id));
  statements.push(
    d.id
      ? db.prepare("UPDATE pricing_packages SET name=?,description=?,is_default=?,active=?,updated_at=? WHERE id=?").bind(d.name, d.description, d.isDefault ? 1 : 0, d.active ? 1 : 0, stamp, id)
      : db.prepare("INSERT INTO pricing_packages(id,name,description,is_default,active,created_at,updated_at) VALUES(?,?,?,?,?,?,?)").bind(id, d.name, d.description, d.isDefault ? 1 : 0, d.active ? 1 : 0, stamp, stamp),
    db.prepare("DELETE FROM pricing_package_prices WHERE package_id=?").bind(id),
    ...d.prices.map((x) => db.prepare("INSERT INTO pricing_package_prices(package_id,variant_id,price_cents) SELECT ?,id,? FROM product_variants WHERE id=?").bind(id, x.priceCents, x.variantId)),
  );
  try {
    await db.batch(statements);
  } catch (e) {
    return c.json({ error: /UNIQUE/i.test(String(e)) ? "A package with this name already exists" : String((e as Error).message) }, 409);
  }
  await audit(db, p.id, d.id ? "package.updated" : "package.created", id, JSON.stringify({ name: d.name, prices: d.prices.length }));
  return c.json({ id });
});

routes.delete("/pricing-packages/:id", async (c) => {
  const p = current(c);
  if (!p.admin) return c.json({ error: "Admin only" }, 403);
  const db = c.env.DB,
    id = c.req.param("id");
  const used = await db.prepare("SELECT COUNT(*) AS n FROM customers WHERE pricing_package_id=?").bind(id).first<{ n: number }>();
  if (used?.n) {
    await db.prepare("UPDATE pricing_packages SET active=0,is_default=0,updated_at=? WHERE id=?").bind(now(), id).run();
    return c.json({ ok: true, mode: "archived" });
  }
  await db.batch([db.prepare("DELETE FROM pricing_package_prices WHERE package_id=?").bind(id), db.prepare("DELETE FROM pricing_packages WHERE id=?").bind(id)]);
  await audit(db, p.id, "package.deleted", id);
  return c.json({ ok: true, mode: "deleted" });
});

/** Make a shop a Special Customer / change its package, discount and credit settings.
 *  Admin: everything. Sales rep: can only mark an assigned shop as special (gets the default package). */
routes.put("/customers/:id/special", async (c) => {
  const p = current(c),
    db = c.env.DB,
    id = c.req.param("id");
  const parsed = z
    .object({
      isSpecial: z.boolean(),
      packageId: z.string().max(64).nullable().optional(),
      discountType: z.enum(["none", "percent", "fixed"]).optional(),
      discountValue: z.number().int().nonnegative().max(100_000_000).optional(),
      creditDays: z.number().int().min(0).max(45).optional(),
      creditLimitCents: z.number().int().nonnegative().optional(),
      allowFullCredit: z.boolean().nullable().optional(),
      specialFreeIssueRules: specialFreeIssueRules.nullable().optional(),
    })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Check the special customer details" }, 400);
  const d = parsed.data;
  const cust = await db.prepare("SELECT id,is_special FROM customers WHERE id=? AND active=1").bind(id).first<{ id: string; is_special: number }>();
  if (!cust) return c.json({ error: "Customer not found" }, 404);
  if (!p.admin) {
    if (!(await permission(c, p, "customers.create"))) return c.json({ error: "Forbidden" }, 403);
    const assigned = await db.prepare("SELECT 1 FROM customer_assignments WHERE customer_id=? AND rep_id=?").bind(id, p.id).first();
    if (!assigned) return c.json({ error: "Customer not assigned" }, 403);
    if (!d.isSpecial || cust.is_special) return c.json({ error: "Only the admin can change a Special Customer's package, discount or credit." }, 403);
    const def = await db.prepare("SELECT id FROM pricing_packages WHERE is_default=1 AND active=1").first<{ id: string }>();
    await db.prepare("UPDATE customers SET is_special=1,pricing_package_id=? WHERE id=?").bind(def?.id ?? null, id).run();
    await audit(db, p.id, "customer.special", id, "marked special by rep (default package)");
    return c.json({ ok: true });
  }
  if (d.packageId) {
    const pk = await db.prepare("SELECT 1 FROM pricing_packages WHERE id=?").bind(d.packageId).first();
    if (!pk) return c.json({ error: "Package not found" }, 404);
  }
  if (d.discountType === "percent" && (d.discountValue ?? 0) > 10000) return c.json({ error: "Percentage must be 100% or less" }, 400);
  await db
    .prepare(
      `UPDATE customers SET is_special=?,pricing_package_id=?,special_discount_type=COALESCE(?,special_discount_type),special_discount_value=COALESCE(?,special_discount_value),
       credit_days=COALESCE(?,credit_days),credit_limit_cents=COALESCE(?,credit_limit_cents),allow_full_credit=?,
       special_free_issue_rules=CASE WHEN ?=1 THEN ? WHEN ?=0 THEN NULL ELSE special_free_issue_rules END WHERE id=?`,
    )
    .bind(
      d.isSpecial ? 1 : 0,
      d.isSpecial ? d.packageId ?? null : null,
      d.isSpecial ? d.discountType ?? null : "none",
      d.isSpecial ? d.discountValue ?? null : 0,
      d.creditDays ?? null,
      d.creditLimitCents ?? null,
      d.allowFullCredit === undefined || d.allowFullCredit === null ? null : d.allowFullCredit ? 1 : 0,
      d.specialFreeIssueRules !== undefined ? 1 : d.isSpecial ? -1 : 0,
      d.specialFreeIssueRules == null ? null : JSON.stringify(d.specialFreeIssueRules),
      d.isSpecial ? 1 : 0,
      id,
    )
    .run();
  await audit(db, p.id, "customer.special", id, JSON.stringify(d));
  return c.json({ ok: true });
});

routes.get("/special-customers", async (c) => {
  const denied = await guard(c, "customers.view");
  if (denied) return denied;
  const p = current(c);
  const all = p.admin || (await permission(c, p, "customers.view_all"));
  const rows = await c.env.DB.prepare(
    `SELECT c.id,c.shop_name,c.owner_name,c.phone,c.address,c.location,c.type,c.credit_days,c.credit_limit_cents,c.special_discount_type,c.special_discount_value,c.allow_full_credit,c.pricing_package_id,c.special_free_issue_rules,pp.name AS package_name,
       COALESCE((SELECT SUM(i.total_cents-i.paid_cents) FROM invoices i WHERE i.customer_id=c.id AND i.status='posted'),0) AS outstanding_cents,
       COALESCE((SELECT SUM(i.total_cents) FROM invoices i WHERE i.customer_id=c.id AND i.status='posted'),0) AS purchases_cents,
       (SELECT MAX(i.created_at) FROM invoices i WHERE i.customer_id=c.id AND i.status='posted') AS last_purchase_at,
       (SELECT MIN(i.due_at) FROM invoices i WHERE i.customer_id=c.id AND i.status='posted' AND i.total_cents>i.paid_cents) AS next_due
     FROM customers c LEFT JOIN pricing_packages pp ON pp.id=c.pricing_package_id
     WHERE c.is_special=1 AND c.active=1 AND (?1=1 OR c.id IN (SELECT customer_id FROM customer_assignments WHERE rep_id=?2))
     ORDER BY c.shop_name LIMIT 500`,
  )
    .bind(all ? 1 : 0, p.id)
    .all();
  return c.json(rows.results);
});

routes.get("/credit-policy", async (c) => c.json(await creditPolicy(c.env.DB)));
routes.put("/credit-policy", async (c) => {
  const p = current(c);
  if (!p.admin) return c.json({ error: "Admin only" }, 403);
  const parsed = z
    .object({ allowFullCredit: z.boolean(), minUpfrontType: z.enum(["none", "fixed", "percent"]), minUpfrontValue: z.number().int().nonnegative().max(100_000_000), defaultCreditDays: z.number().int().min(0).max(45).optional() })
    .safeParse(await c.req.json().catch(() => null));
  if (!parsed.success || (parsed.data.minUpfrontType === "percent" && parsed.data.minUpfrontValue > 100)) return c.json({ error: "Check the credit policy" }, 400);
  const v = { ...DEFAULT_CREDIT_POLICY, ...parsed.data };
  await c.env.DB.prepare("INSERT INTO system_settings(key,value) VALUES('credit_policy',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify(v)).run();
  await audit(c.env.DB, p.id, "settings.credit_policy", "credit_policy", JSON.stringify(v));
  return c.json(v);
});

/** How much bill discount sales reps may give (admin is never limited). */
routes.get("/discount-policy", async (c) => c.json(await discountPolicy(c.env.DB)));
routes.put("/discount-policy", async (c) => {
  const p = current(c);
  if (!p.admin) return c.json({ error: "Admin only" }, 403);
  const parsed = z.object({ repDiscountAllowed: z.boolean(), repMaxPercent: z.number().min(0).max(100) }).safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Check the discount rule" }, 400);
  await c.env.DB.prepare("INSERT INTO system_settings(key,value) VALUES('discount_policy',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(JSON.stringify(parsed.data)).run();
  await audit(c.env.DB, p.id, "settings.discount_policy", "discount_policy", JSON.stringify(parsed.data));
  return c.json(parsed.data);
});

export default routes;
