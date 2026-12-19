// Sales summary for a day or any date range (up to ~6 months), Asia/Colombo days.
// Read-only: what was sold, to which shop, free issues, payments, by product / shop / rep / day.
import { Hono } from "hono";
import { current, guard, type Env } from "./security";

const routes = new Hono<Env>();
const FREE_PREFIX = "Free issue: ";
const DAY = 24 * 3600 * 1000;
const MAX_DAYS = 190;

/** "Name · pack" → free packets, from the invoice notes written at billing. */
function parseFree(notes: string): Map<string, number> {
  const out = new Map<string, number>();
  const line = (notes || "").split("\n").find((l) => l.startsWith(FREE_PREFIX));
  if (!line) return out;
  for (const part of line.slice(FREE_PREFIX.length).split(", ")) {
    const m = part.match(/^(.*) × (\d+)$/);
    if (m) out.set(m[1].trim(), Number(m[2]));
  }
  return out;
}
const colomboStart = (d: string) => new Date(`${d}T00:00:00+05:30`).getTime();
const colomboDate = (ms: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Colombo" }).format(new Date(ms));

type Inv = { special_customer: number; id: string; number: string; created_at: string; customer_id: string; shop_name: string; rep_id: string; rep_name: string; total_cents: number; paid_cents: number; subtotal_cents: number; item_discount_cents: number; invoice_discount_cents: number; payment_method: string | null; notes: string | null };
type Item = { price_type: string; stock_multiplier: number; invoice_id: string; variant_id: string; product: string; label: string; quantity: number; unit_price_cents: number; cost_cents: number; line_cents: number; item_discount_cents: number };

async function totalsOnly(db: D1Database, from: string, to: string, admin: boolean, repId: string | null) {
  const r = await db
    .prepare(`SELECT COUNT(*) AS invoices,COALESCE(SUM(total_cents),0) AS total_cents,COALESCE(SUM(paid_cents),0) AS paid_cents FROM invoices WHERE status='posted' AND created_at>=? AND created_at<? AND (? IS NULL OR rep_id=?)`)
    .bind(from, to, repId, repId)
    .first<{ invoices: number; total_cents: number; paid_cents: number }>();
  return r || { invoices: 0, total_cents: 0, paid_cents: 0 };
}

routes.get("/sales-summary", async (c) => {
  const denied = await guard(c, "invoices.view");
  if (denied) return denied;
  const p = current(c),
    db = c.env.DB;
  const fromD = c.req.query("from") || colomboDate(Date.now()),
    toD = c.req.query("to") || fromD;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromD) || !/^\d{4}-\d{2}-\d{2}$/.test(toD)) return c.json({ error: "Invalid date" }, 400);
  const startMs = colomboStart(fromD),
    endMs = colomboStart(toD) + DAY;
  if (!(endMs > startMs)) return c.json({ error: "The end date must be on or after the start date" }, 400);
  const days = Math.round((endMs - startMs) / DAY);
  if (days > MAX_DAYS) return c.json({ error: "Choose a period of 6 months or less" }, 400);
  // Reps always see only their own sales; admin can see everyone or one rep.
  const repId = p.admin ? c.req.query("repId") || null : p.id;
  const from = new Date(startMs).toISOString(),
    to = new Date(endMs).toISOString();
  // Optional filters: shop, payment status (paid / partial / unpaid), product category.
  const customerId = c.req.query("customerId") || null,
    payStatus = ["paid", "partial", "unpaid"].includes(c.req.query("paymentStatus") || "") ? c.req.query("paymentStatus")! : null,
    categoryId = c.req.query("categoryId") || null,
    areaId = c.req.query("areaId") || null;
  const scope = `AND (?3 IS NULL OR i.rep_id=?3) AND (?4 IS NULL OR i.customer_id=?4)
    AND (?5 IS NULL OR (?5='paid' AND i.paid_cents>=i.total_cents) OR (?5='partial' AND i.paid_cents>0 AND i.paid_cents<i.total_cents) OR (?5='unpaid' AND i.paid_cents=0 AND i.total_cents>0))
    AND (?6 IS NULL OR EXISTS(SELECT 1 FROM invoice_items x JOIN product_variants xv ON xv.id=x.variant_id JOIN products xp ON xp.id=xv.product_id WHERE x.invoice_id=i.id AND xp.category_id=?6))
    AND (?7 IS NULL OR i.area_id=?7)`;

  const [inv, items, pays, returns, freeIssues, voided, prev] = await Promise.all([
    db
      .prepare(
        `SELECT i.special_customer,i.id,i.number,i.created_at,i.customer_id,c.shop_name,i.rep_id,u.name AS rep_name,i.total_cents,i.paid_cents,i.subtotal_cents,i.item_discount_cents,i.invoice_discount_cents,i.payment_method,i.notes
         FROM invoices i JOIN customers c ON c.id=i.customer_id LEFT JOIN users u ON u.id=i.rep_id
         WHERE i.status='posted' AND i.created_at>=?1 AND i.created_at<?2 ${scope} ORDER BY i.created_at LIMIT 5000`,
      )
      .bind(from, to, repId, customerId, payStatus, categoryId, areaId)
      .all<Inv>(),
    db
      .prepare(
        `SELECT ii.price_type,ii.stock_multiplier,ii.invoice_id,ii.variant_id,pr.name AS product,v.label,ii.quantity,ii.unit_price_cents,ii.cost_cents,ii.line_cents,ii.item_discount_cents
         FROM invoice_items ii JOIN invoices i ON i.id=ii.invoice_id JOIN product_variants v ON v.id=ii.variant_id JOIN products pr ON pr.id=v.product_id
         WHERE i.status='posted' AND i.created_at>=?1 AND i.created_at<?2 ${scope} AND (?6 IS NULL OR pr.category_id=?6) LIMIT 50000`,
      )
      .bind(from, to, repId, customerId, payStatus, categoryId, areaId)
      .all<Item>(),
    db
      .prepare(
        `SELECT pay.id,pay.created_at,pay.amount_cents,pay.method,i.number,i.created_at AS invoice_at,c.shop_name
         FROM payments pay JOIN invoices i ON i.id=pay.invoice_id JOIN customers c ON c.id=i.customer_id
         WHERE pay.created_at>=?1 AND pay.created_at<?2 ${scope} ORDER BY pay.created_at LIMIT 5000`,
      )
      .bind(from, to, repId, customerId, payStatus, categoryId, areaId)
      .all<{ id: string; created_at: string; amount_cents: number; method: string; number: string; invoice_at: string; shop_name: string }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS n,COALESCE(SUM(cn.total_cents),0) AS total_cents FROM credit_notes cn JOIN invoices i ON i.id=cn.invoice_id
         WHERE cn.status='posted' AND cn.created_at>=?1 AND cn.created_at<?2 ${scope}`,
      )
      .bind(from, to, repId, customerId, payStatus, categoryId, areaId)
      .first<{ n: number; total_cents: number }>(),
    db
      .prepare(
        `SELECT fi.customer_id,c.shop_name,pr.name AS product,v.label,fii.variant_id,fii.quantity
         FROM free_issues fi JOIN free_issue_items fii ON fii.free_issue_id=fi.id JOIN customers c ON c.id=fi.customer_id
         JOIN product_variants v ON v.id=fii.variant_id JOIN products pr ON pr.id=v.product_id
         WHERE fi.status='confirmed' AND fi.created_at>=?1 AND fi.created_at<?2 AND (?3 IS NULL OR fi.rep_id=?3) AND (?4 IS NULL OR fi.customer_id=?4) AND (?5 IS NULL OR pr.category_id=?5)`,
      )
      .bind(from, to, repId, customerId, categoryId)
      .all<{ customer_id: string; shop_name: string; product: string; label: string; variant_id: string; quantity: number }>(),
    db
      .prepare(`SELECT COUNT(*) AS n FROM invoices i WHERE i.status='cancelled' AND i.created_at>=?1 AND i.created_at<?2 ${scope}`)
      .bind(from, to, repId, customerId, payStatus, categoryId, areaId)
      .first<{ n: number }>(),
    totalsOnly(db, new Date(startMs - days * DAY).toISOString(), from, !!p.admin, repId),
  ]);

  const invById = new Map(inv.results.map((i) => [i.id, i]));
  const freeByInv = new Map(inv.results.map((i) => [i.id, parseFree(i.notes || "")]));

  type ProdRow = { variantId: string; product: string; label: string; soldQty: number; freeQty: number; totalQty: number; amountCents: number; costCents: number; shops: Set<string> };
  type ShopRow = { customerId: string; shopName: string; invoices: Array<{ id: string; number: string; at: string; totalCents: number; paidCents: number; rep: string }>; items: Map<string, { product: string; label: string; soldQty: number; freeQty: number; amountCents: number }>; totalCents: number; paidCents: number };
  const products = new Map<string, ProdRow>(),
    shops = new Map<string, ShopRow>(),
    reps = new Map<string, { repId: string; name: string; invoices: number; totalCents: number; paidCents: number; shops: Set<string> }>(),
    byDay = new Map<string, { date: string; invoices: number; totalCents: number; paidCents: number; units: number }>();

  const shopOf = (id: string, name: string) => {
    let s = shops.get(id);
    if (!s) shops.set(id, (s = { customerId: id, shopName: name, invoices: [], items: new Map(), totalCents: 0, paidCents: 0 }));
    return s;
  };
  for (const i of inv.results) {
    const s = shopOf(i.customer_id, i.shop_name);
    s.invoices.push({ id: i.id, number: i.number, at: i.created_at, totalCents: i.total_cents, paidCents: i.paid_cents, rep: i.rep_name || "" });
    s.totalCents += i.total_cents;
    s.paidCents += i.paid_cents;
    const r = reps.get(i.rep_id) || { repId: i.rep_id, name: i.rep_name || "—", invoices: 0, totalCents: 0, paidCents: 0, shops: new Set<string>() };
    r.invoices++;
    r.totalCents += i.total_cents;
    r.paidCents += i.paid_cents;
    r.shops.add(i.customer_id);
    reps.set(i.rep_id, r);
    const d = colomboDate(Date.parse(i.created_at));
    const day = byDay.get(d) || { date: d, invoices: 0, totalCents: 0, paidCents: 0, units: 0 };
    day.invoices++;
    day.totalCents += i.total_cents;
    day.paidCents += i.paid_cents;
    byDay.set(d, day);
  }
  const byPriceType: Record<string, number> = {};
  let stockUnits = 0,
    specialSales = 0;
  for (const i of inv.results) if (i.special_customer) specialSales += i.total_cents;
  let units = 0,
    freeUnits = 0,
    freeValueCents = 0,
    costCents = 0;
  for (const it of items.results) {
    const i = invById.get(it.invoice_id);
    if (!i) continue;
    const free = Math.min(freeByInv.get(it.invoice_id)?.get(`${it.product} · ${it.label}`) || 0, it.quantity);
    const sold = it.quantity - free;
    byPriceType[it.price_type] = (byPriceType[it.price_type] || 0) + it.line_cents;
    stockUnits += it.quantity * Math.max(1, it.stock_multiplier || 1);
    freeValueCents += Math.min(free * it.unit_price_cents, it.item_discount_cents);
    const pr = products.get(it.variant_id) || { variantId: it.variant_id, product: it.product, label: it.label, soldQty: 0, freeQty: 0, totalQty: 0, amountCents: 0, costCents: 0, shops: new Set<string>() };
    pr.soldQty += sold;
    pr.freeQty += free;
    pr.totalQty += it.quantity;
    pr.amountCents += it.line_cents;
    pr.costCents += it.cost_cents * it.quantity;
    pr.shops.add(i.customer_id);
    products.set(it.variant_id, pr);
    const s = shopOf(i.customer_id, i.shop_name);
    const si = s.items.get(it.variant_id) || { product: it.product, label: it.label, soldQty: 0, freeQty: 0, amountCents: 0 };
    si.soldQty += sold;
    si.freeQty += free;
    si.amountCents += it.line_cents;
    s.items.set(it.variant_id, si);
    units += it.quantity;
    freeUnits += free;
    costCents += it.cost_cents * it.quantity;
    const day = byDay.get(colomboDate(Date.parse(i.created_at)));
    if (day) day.units += it.quantity;
  }
  // Free issues made with the separate "Free Issues" form (not on a bill).
  for (const f of freeIssues.results) {
    const pr = products.get(f.variant_id) || { variantId: f.variant_id, product: f.product, label: f.label, soldQty: 0, freeQty: 0, totalQty: 0, amountCents: 0, costCents: 0, shops: new Set<string>() };
    pr.freeQty += f.quantity;
    pr.totalQty += f.quantity;
    pr.shops.add(f.customer_id);
    products.set(f.variant_id, pr);
    const s = shopOf(f.customer_id, f.shop_name);
    const si = s.items.get(f.variant_id) || { product: f.product, label: f.label, soldQty: 0, freeQty: 0, amountCents: 0 };
    si.freeQty += f.quantity;
    s.items.set(f.variant_id, si);
    units += f.quantity;
    freeUnits += f.quantity;
  }

  const totalCents = inv.results.reduce((a, i) => a + i.total_cents, 0),
    paidAtBilling = inv.results.reduce((a, i) => a + i.paid_cents, 0),
    discounts = inv.results.reduce((a, i) => a + i.item_discount_cents + i.invoice_discount_cents, 0);
  const byMethod: Record<string, number> = {};
  for (const x of pays.results) byMethod[x.method] = (byMethod[x.method] || 0) + x.amount_cents;
  const collected = pays.results.reduce((a, x) => a + x.amount_cents, 0);
  const oldDebtCollected = pays.results.filter((x) => x.invoice_at < from).reduce((a, x) => a + x.amount_cents, 0);

  return c.json({
    from: fromD,
    to: toD,
    days,
    repId,
    totals: {
      invoices: inv.results.length,
      shops: new Set(inv.results.map((i) => i.customer_id)).size,
      totalCents,
      discountCents: Math.max(0, discounts - freeValueCents), // real discounts (free packets shown separately)
      freeValueCents,
      paidAtBillingCents: paidAtBilling,
      creditCents: totalCents - paidAtBilling,
      units,
      freeUnits,
      soldUnits: units - freeUnits,
      grossProfitCents: totalCents - costCents,
      stockUnits, // physical stock units deducted (catering 1 = 10)
      byPriceType, // retail / wholesale / special / shop line amounts
      specialSalesCents: specialSales,
      cashSalesCents: inv.results.filter((i) => i.paid_cents >= i.total_cents).reduce((a, i) => a + i.total_cents, 0),
      creditSalesCents: inv.results.filter((i) => i.paid_cents < i.total_cents).reduce((a, i) => a + i.total_cents, 0),
      collectedCents: collected,
      oldDebtCollectedCents: oldDebtCollected,
      byMethod,
      returns: returns || { n: 0, total_cents: 0 },
      voidedInvoices: voided?.n || 0,
    },
    previous: { from: colomboDate(startMs - days * DAY), to: colomboDate(startMs - DAY), invoices: prev.invoices, totalCents: prev.total_cents },
    products: [...products.values()].map((x) => ({ ...x, shops: x.shops.size })).sort((a, b) => b.totalQty - a.totalQty),
    shops: [...shops.values()]
      .map((s) => ({ ...s, items: [...s.items.values()].sort((a, b) => b.soldQty + b.freeQty - (a.soldQty + a.freeQty)) }))
      .sort((a, b) => b.totalCents - a.totalCents),
    reps: [...reps.values()].map((r) => ({ ...r, shops: r.shops.size })).sort((a, b) => b.totalCents - a.totalCents),
    byDay: [...byDay.values()].sort((a, b) => a.date.localeCompare(b.date)),
    payments: pays.results.slice(-300).reverse(),
  });
});

/** Stock balance summary per product for a period: opening, received, transfers, sold, free, returns, adjustments, closing. */
routes.get("/stock-summary", async (c) => {
  const denied = await guard(c, "stock.view");
  if (denied) return denied;
  const p = current(c),
    db = c.env.DB;
  const fromD = c.req.query("from") || colomboDate(Date.now()),
    toD = c.req.query("to") || fromD,
    wh = c.req.query("warehouseId") || "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromD) || !/^\d{4}-\d{2}-\d{2}$/.test(toD)) return c.json({ error: "Invalid date" }, 400);
  const startMs = colomboStart(fromD),
    endMs = colomboStart(toD) + DAY;
  if (!(endMs > startMs) || (endMs - startMs) / DAY > MAX_DAYS) return c.json({ error: "Choose a period of 6 months or less" }, 400);
  const from = new Date(startMs).toISOString(),
    to = new Date(endMs).toISOString();
  // Warehouses in scope: admin all (or one), rep only own stock locations.
  const whs = (
    await db.prepare("SELECT id,name FROM warehouses WHERE (?1=1 OR rep_id=?2) AND (?3='' OR id=?3)").bind(p.admin ? 1 : 0, p.id, wh).all<{ id: string; name: string }>()
  ).results;
  const ids = new Set(whs.map((w) => w.id));
  if (!ids.size) return c.json({ from: fromD, to: toD, warehouses: [], rows: [] });
  const [variants, balances, moves, billed] = await Promise.all([
    db.prepare("SELECT v.id,p.name,p.sku,v.label,v.stock_multiplier,v.low_stock FROM product_variants v JOIN products p ON p.id=v.product_id WHERE p.active=1").all<{ id: string; name: string; sku: string; label: string; stock_multiplier: number; low_stock: number }>(),
    db.prepare("SELECT warehouse_id,variant_id,quantity FROM stock_balances").all<{ warehouse_id: string; variant_id: string; quantity: number }>(),
    db.prepare("SELECT variant_id,from_warehouse,to_warehouse,quantity,reason,created_at FROM stock_movements WHERE created_at>=? ORDER BY created_at LIMIT 100000").bind(from).all<{ variant_id: string; from_warehouse: string | null; to_warehouse: string | null; quantity: number; reason: string; created_at: string }>(),
    db.prepare("SELECT ii.variant_id,i.warehouse_id,SUM(ii.quantity) AS q FROM invoice_items ii JOIN invoices i ON i.id=ii.invoice_id WHERE i.status='posted' AND i.created_at>=? AND i.created_at<? GROUP BY ii.variant_id,i.warehouse_id").bind(from, to).all<{ variant_id: string; warehouse_id: string; q: number }>(),
  ]);
  type Row = { variantId: string; product: string; sku: string; label: string; multiplier: number; lowStock: number; current: number; opening: number; received: number; transferIn: number; transferOut: number; sold: number; billedQty: number; free: number; returns: number; adjustOut: number; consignment: number; closing: number };
  const rows = new Map<string, Row>();
  for (const v of variants.results)
    rows.set(v.id, { variantId: v.id, product: v.name, sku: v.sku, label: v.label, multiplier: v.stock_multiplier || 1, lowStock: v.low_stock, current: 0, opening: 0, received: 0, transferIn: 0, transferOut: 0, sold: 0, billedQty: 0, free: 0, returns: 0, adjustOut: 0, consignment: 0, closing: 0 });
  for (const b of balances.results) if (ids.has(b.warehouse_id) && rows.has(b.variant_id)) rows.get(b.variant_id)!.current += b.quantity;
  const after = new Map<string, number>(); // net change after the period (to rebuild closing)
  const since = new Map<string, number>(); // net change since period start (to rebuild opening)
  const RETURN = new Set(["invoice_reversal", "customer_return", "route_return", "consignment_return"]);
  for (const m of moves.results) {
    const r = rows.get(m.variant_id);
    if (!r) continue;
    const inn = !!m.to_warehouse && ids.has(m.to_warehouse),
      out = !!m.from_warehouse && ids.has(m.from_warehouse);
    if (!inn && !out) continue;
    const net = (inn ? m.quantity : 0) - (out ? m.quantity : 0);
    since.set(m.variant_id, (since.get(m.variant_id) || 0) + net);
    if (m.created_at >= to) {
      after.set(m.variant_id, (after.get(m.variant_id) || 0) + net);
      continue;
    }
    if (inn && out) continue; // moved between two of the selected locations
    if (inn && m.from_warehouse) r.transferIn += m.quantity;
    else if (out && m.to_warehouse) r.transferOut += m.quantity;
    else if (inn) RETURN.has(m.reason) ? (r.returns += m.quantity) : (r.received += m.quantity);
    else if (m.reason === "sale") r.sold += m.quantity;
    else if (m.reason === "free_issue") r.free += m.quantity;
    else if (m.reason.startsWith("consignment")) r.consignment += m.quantity;
    else r.adjustOut += m.quantity;
  }
  for (const b of billed.results) if (ids.has(b.warehouse_id) && rows.has(b.variant_id)) rows.get(b.variant_id)!.billedQty += b.q;
  for (const r of rows.values()) {
    r.opening = r.current - (since.get(r.variantId) || 0);
    r.closing = r.current - (after.get(r.variantId) || 0);
  }
  return c.json({
    from: fromD,
    to: toD,
    warehouses: whs,
    rows: [...rows.values()].filter((r) => r.opening || r.closing || r.received || r.sold || r.free || r.returns || r.transferIn || r.transferOut || r.adjustOut || r.current).sort((a, b) => a.sku.localeCompare(b.sku) || a.product.localeCompare(b.product)),
  });
});

export default routes;
