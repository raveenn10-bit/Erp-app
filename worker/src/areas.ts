import { Hono } from "hono";
import { z } from "zod";
import { audit, current, guard, now, permission, uuid, type Env } from "./security";

/** Customer routes / areas: list, add (anyone who can add shops), rename/hide (admin), route-wise report. */
const routes = new Hono<Env>();
const name = z.string().trim().min(2, "Enter a route name").max(60).regex(/^[\p{L}\p{N} .,'()&/-]+$/u, "Use letters and numbers only");

routes.get("/areas", async (c) => {
  const rows = await c.env.DB.prepare(
    "SELECT a.id,a.name,a.active,(SELECT COUNT(*) FROM customers x WHERE x.area_id=a.id AND x.active=1) AS customers FROM sales_areas a ORDER BY a.active DESC,a.name",
  ).all();
  return c.json(rows.results);
});

routes.post("/areas", async (c) => {
  const denied = await guard(c, "customers.create");
  if (denied) return denied;
  const d = z.object({ name }).safeParse(await c.req.json().catch(() => null));
  if (!d.success) return c.json({ error: d.error.issues[0]?.message || "Enter a route name" }, 400);
  const clean = d.data.name.replace(/\s+/g, " ");
  const db = c.env.DB;
  const existing = await db.prepare("SELECT id,name,active FROM sales_areas WHERE name=? COLLATE NOCASE").bind(clean).first<{ id: string; name: string; active: number }>();
  if (existing) {
    if (!existing.active && current(c).admin) await db.prepare("UPDATE sales_areas SET active=1 WHERE id=?").bind(existing.id).run();
    return c.json({ error: `Route "${existing.name}" already exists — pick it from the list.`, id: existing.id, name: existing.name }, 409);
  }
  const id = uuid();
  await db.prepare("INSERT INTO sales_areas(id,name,active,created_by,created_at) VALUES(?,?,1,?,?)").bind(id, clean, current(c).id, now()).run();
  await audit(db, current(c).id, "area.created", id, clean);
  return c.json({ id, name: clean, active: 1 }, 201);
});

routes.patch("/areas/:id", async (c) => {
  const p = current(c);
  if (!p.admin) return c.json({ error: "Admin only" }, 403);
  const d = z.object({ name: name.optional(), active: z.boolean().optional() }).safeParse(await c.req.json().catch(() => null));
  if (!d.success) return c.json({ error: d.error.issues[0]?.message || "Check the route" }, 400);
  const db = c.env.DB, id = c.req.param("id");
  if (d.data.name) {
    const clash = await db.prepare("SELECT id FROM sales_areas WHERE name=? COLLATE NOCASE AND id<>?").bind(d.data.name.replace(/\s+/g, " "), id).first();
    if (clash) return c.json({ error: "Another route already has this name" }, 409);
  }
  const r = await db
    .prepare("UPDATE sales_areas SET name=COALESCE(?,name),active=COALESCE(?,active) WHERE id=?")
    .bind(d.data.name ? d.data.name.replace(/\s+/g, " ") : null, d.data.active === undefined ? null : d.data.active ? 1 : 0, id)
    .run();
  if (!r.meta.changes) return c.json({ error: "Route not found" }, 404);
  await audit(db, p.id, "area.updated", id, JSON.stringify(d.data));
  return c.json({ ok: true });
});

/** Route-wise report: sales, cash at billing, credit, collections (by the bill's route), outstanding and shops (by the shop's current route). */
routes.get("/area-report", async (c) => {
  const denied = await guard(c, "invoices.view");
  if (denied) return denied;
  const p = current(c), db = c.env.DB;
  const from = c.req.query("from") || "2000-01-01", to = c.req.query("to") || "2100-01-01";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return c.json({ error: "Invalid date" }, 400);
  const start = new Date(`${from}T00:00:00+05:30`).toISOString(), end = new Date(new Date(`${to}T00:00:00+05:30`).getTime() + 86400000).toISOString();
  const all = p.admin || (await permission(c, p, "customers.view_all")) ? 1 : 0;
  const mine = "(?3=1 OR i.rep_id=?4)";
  const [sales, pays, owed, shops] = await Promise.all([
    db.prepare(`SELECT COALESCE(i.area_id,c.area_id,'') AS area_id,COUNT(*) AS invoices,COUNT(DISTINCT i.customer_id) AS buying_shops,SUM(i.total_cents) AS sales_cents,SUM(i.total_cents-i.paid_cents) AS credit_cents,
        SUM(i.item_discount_cents+i.invoice_discount_cents) AS discount_cents
      FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.status='posted' AND i.created_at>=?1 AND i.created_at<?2 AND ${mine} GROUP BY 1`).bind(start, end, all, p.id).all<any>(),
    db.prepare(`SELECT COALESCE(i.area_id,c.area_id,'') AS area_id,SUM(pay.amount_cents) AS collected_cents
      FROM payments pay JOIN invoices i ON i.id=pay.invoice_id JOIN customers c ON c.id=i.customer_id WHERE pay.created_at>=?1 AND pay.created_at<?2 AND ${mine} GROUP BY 1`).bind(start, end, all, p.id).all<any>(),
    db.prepare(`SELECT COALESCE(c.area_id,'') AS area_id,SUM(i.total_cents-i.paid_cents) AS outstanding_cents,SUM(CASE WHEN i.due_at<?1 THEN i.total_cents-i.paid_cents ELSE 0 END) AS overdue_cents
      FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.status='posted' AND i.total_cents>i.paid_cents AND ${mine} GROUP BY 1`).bind(new Date().toISOString(), null, all, p.id).all<any>(),
    db.prepare(`SELECT COALESCE(c.area_id,'') AS area_id,COUNT(*) AS shops,SUM(c.is_special) AS special_shops FROM customers c
      WHERE c.active=1 AND (?1=1 OR EXISTS(SELECT 1 FROM customer_assignments a WHERE a.customer_id=c.id AND a.rep_id=?2)) GROUP BY 1`).bind(all, p.id).all<any>(),
  ]);
  const names = new Map(((await db.prepare("SELECT id,name FROM sales_areas").all<{ id: string; name: string }>()).results).map((a) => [a.id, a.name]));
  type Row = { areaId: string; name: string; shops: number; specialShops: number; invoices: number; buyingShops: number; salesCents: number; creditCents: number; discountCents: number; collectedCents: number; outstandingCents: number; overdueCents: number };
  const rows = new Map<string, Row>();
  const row = (id: string) => {
    if (!rows.has(id)) rows.set(id, { areaId: id, name: id ? names.get(id) || "(removed route)" : "No route", shops: 0, specialShops: 0, invoices: 0, buyingShops: 0, salesCents: 0, creditCents: 0, discountCents: 0, collectedCents: 0, outstandingCents: 0, overdueCents: 0 });
    return rows.get(id)!;
  };
  for (const a of names.keys()) row(a);
  for (const s of shops.results) Object.assign(row(s.area_id), { shops: s.shops, specialShops: s.special_shops || 0 });
  for (const s of sales.results) Object.assign(row(s.area_id), { invoices: s.invoices, buyingShops: s.buying_shops, salesCents: s.sales_cents || 0, creditCents: s.credit_cents || 0, discountCents: s.discount_cents || 0 });
  for (const s of pays.results) row(s.area_id).collectedCents = s.collected_cents || 0;
  for (const s of owed.results) Object.assign(row(s.area_id), { outstandingCents: s.outstanding_cents || 0, overdueCents: s.overdue_cents || 0 });
  return c.json({ from, to, rows: [...rows.values()].sort((a, b) => (a.areaId ? 0 : 1) - (b.areaId ? 0 : 1) || b.salesCents - a.salesCents || a.name.localeCompare(b.name)) });
});

export default routes;
