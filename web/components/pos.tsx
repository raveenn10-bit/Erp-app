'use client';
// POS billing: category + image product grid on the left, live invoice on the right
// (bottom sheet on phones). Posts to the same /billing/invoices API as the classic
// form, so stock, free issue, credit and offline sync behave exactly the same.
import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Banknote, Check, ChevronUp, CreditCard, Crown, Gift, Minus, Package, PauseCircle, PlayCircle, Plus, Search, ShoppingCart, Tag, Trash2, Users, X } from 'lucide-react';
import { api, idempotency, money } from '@/lib/api';
import { apiBase } from '@/lib/http';
import { toast } from '@/lib/native';
import { effectiveRules, freeForLines, freeNote, rulesForCustomer, type FreeIssueRule } from '@/lib/free-issue';

export type PosProduct = {
  id: string; variant_id: string; name: string; sku: string; label: string; unit: string; grams?: number | null;
  category?: string | null; category_id?: string | null; image_url?: string | null; brand?: string;
  retail_cents: number; wholesale_cents: number; shop_price_cents: number;
  retail_set?: number; wholesale_set?: number; stock_multiplier?: number; main_stock: number;
};
export type PosCustomer = {
  id: string; shop_name: string; owner_name?: string; address?: string; phone?: string; credit_days: number; credit_limit_cents?: number;
  is_special?: number; pricing_package_id?: string | null; special_discount_type?: 'none' | 'percent' | 'fixed'; special_discount_value?: number; allow_full_credit?: number | null; area_name?: string | null;
  special_free_issue_rules?: string | FreeIssueRule[] | null;
};
type Stock = { warehouse_id: string; warehouse: string; variant_id: string; quantity: number };
type Mode = 'wholesale' | 'retail' | 'special';
type PayMode = 'cash' | 'partial' | 'credit';
type Held = { id: string; owner?: string; at: string; customerId: string; mode: Mode; cart: Record<string, number>; note: string };

const HELD_KEY = 'erp-pos-held-v1';
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Colombo' });
const cents = (v: number | string) => Math.max(0, Math.round((Number(v) || 0) * 100));
/** Uploaded photos live on the Worker; catalogue photos ship with the app. */
export const productImage = (url?: string | null) => (!url ? '' : url.startsWith('/view/') ? `${apiBase}${url}` : url);

function readHeld(): Held[] {
  try { return JSON.parse(localStorage.getItem(HELD_KEY) || '[]'); } catch { return []; }
}
function writeHeld(h: Held[]) {
  try { localStorage.setItem(HELD_KEY, JSON.stringify(h.slice(0, 20))); } catch { /* storage full */ }
}

const CAT_COLORS = ['#1f7a4d', '#2563eb', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#b8860b', '#16a34a', '#dc2626', '#4f46e5'];

/** Admin: set a shop's credit limit / days right from the bill. */
function QuickCredit({ customer, defaultDays }: { customer: PosCustomer; defaultDays: number }) {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(String((customer.credit_limit_cents || 0) / 100 || ''));
  const [days, setDays] = useState(String(customer.credit_days || defaultDays || 30));
  const [busy, setBusy] = useState(false);
  if (!open) return <button type="button" className="pos-quick-credit" onClick={() => setOpen(true)}><CreditCard size={13} /> Set credit</button>;
  async function save() {
    setBusy(true);
    try {
      await api(`/customers/${customer.id}`, { method: 'PATCH', body: JSON.stringify({ creditLimitCents: Math.round((Number(limit) || 0) * 100), creditDays: Math.min(45, Math.max(0, Math.round(Number(days) || 0))) }) });
      await client.invalidateQueries({ queryKey: ['customers'] });
      toast('Credit saved'); setOpen(false);
    } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <div className="pos-quick-credit-form">
      <label>Credit limit (Rs)<input inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value.replace(/[^\d.]/g, ''))} /></label>
      <label>Days (0–45)<input inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} /></label>
      <button type="button" className="primary" disabled={busy} onClick={save}>Save</button>
      <button type="button" className="secondary" onClick={() => setOpen(false)}>Cancel</button>
    </div>
  );
}

export function Pos({ products, customers, stocks, onPosted, userId, admin = false }: { products: PosProduct[]; customers: PosCustomer[]; stocks: Stock[]; onPosted: (id: string) => void; userId: string; admin?: boolean }) {
  const discountRule = useQuery({ queryKey: ['discount-policy'], queryFn: () => api<{ repDiscountAllowed: boolean; repMaxPercent: number }>('/discount-policy') });
  const client = useQueryClient();
  const printSettings = useQuery({ queryKey: ['print-settings'], queryFn: () => api<{ freeIssueRules?: FreeIssueRule[] | null }>('/billing/print-settings') });
  const packages = useQuery({ queryKey: ['pricing-packages'], queryFn: () => api<Array<{ id: string; name: string; active: number; prices: Array<{ variantId: string; priceCents: number }> }>>('/pricing-packages') });
  const policy = useQuery({ queryKey: ['credit-policy'], queryFn: () => api<{ allowFullCredit: boolean; minUpfrontType: 'none' | 'fixed' | 'percent'; minUpfrontValue: number }>('/credit-policy') });

  const warehouses = useMemo(() => [...new Map(stocks.map((s) => [s.warehouse_id, s.warehouse])).entries()], [stocks]);
  const [warehouseId, setWarehouse] = useState('main');
  useEffect(() => {
    if (warehouses.length && !warehouses.some(([id]) => id === warehouseId)) setWarehouse(warehouses[0][0]);
  }, [warehouses, warehouseId]);
  const [customerId, setCustomer] = useState('');
  const [custSearch, setCustSearch] = useState('');
  const [mode, setMode] = useState<Mode>('wholesale');
  const [cat, setCat] = useState('All');
  const [q, setQ] = useState('');
  const [cart, setCart] = useState<Record<string, number>>({});
  const [applyFree, setApplyFree] = useState(true);
  const [discType, setDiscType] = useState<'fixed' | 'percent'>('fixed');
  const [discValue, setDiscValue] = useState('');
  const [payMode, setPayMode] = useState<PayMode>('cash');
  const [method, setMethod] = useState<'cash' | 'bank'>('cash');
  const [cashGiven, setCashGiven] = useState('');
  const [note, setNote] = useState('');
  const [sheet, setSheet] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [held, setHeld] = useState<Held[]>([]);
  const [confirmClear, setConfirmClear] = useState(false);
  useEffect(() => setHeld(readHeld().filter((h) => !h.owner || h.owner === userId)), [userId]);

  const customer = customers.find((c) => c.id === customerId);
  const special = !!customer?.is_special;
  const pack = special ? packages.data?.find((p) => p.id === customer?.pricing_package_id && p.active) : undefined;
  const specialPrice = useMemo(() => new Map((pack?.prices || []).map((x) => [x.variantId, x.priceCents])), [pack]);
  // Picking a Special Customer loads its prices and saved discount automatically.
  useEffect(() => {
    if (!customer) return;
    if (customer.is_special) {
      switchAll('special');
      const t = customer.special_discount_type;
      if (t === 'percent') { setDiscType('percent'); setDiscValue(String((customer.special_discount_value || 0) / 100)); }
      else if (t === 'fixed') { setDiscType('fixed'); setDiscValue(String((customer.special_discount_value || 0) / 100)); }
      else setDiscValue('');
    } else if (mode === 'special') switchAll('wholesale');
    if (!(customer.credit_days || defaultDays)) setPayMode('cash');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId]);

  const stockOf = useMemo(() => {
    const m = new Map<string, number>();
    for (const s of stocks) if (s.warehouse_id === warehouseId) m.set(s.variant_id, s.quantity);
    return m;
  }, [stocks, warehouseId]);
  const byId = useMemo(() => new Map(products.map((p) => [p.variant_id, p])), [products]);
  const categories = useMemo(() => ['All', ...[...new Set(products.map((p) => p.category || 'Other'))].sort()], [products]);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return products.filter((p) => (cat === 'All' || (p.category || 'Other') === cat) && (!s || `${p.name} ${p.label} ${p.sku} ${p.grams ?? ''}`.toLowerCase().includes(s)));
  }, [products, cat, q]);

  /** Unit price for the selected mode, or null when that price is not set. */
  function unit(p: PosProduct, pt: Mode = mode): number | null {
    if (pt === 'special') {
      const sp = specialPrice.get(p.variant_id);
      if (sp !== undefined) return sp;
      return p.wholesale_set === 0 ? null : p.wholesale_cents; // not in the package → wholesale (same as server)
    }
    if (pt === 'retail') return p.retail_set === 0 ? null : p.retail_cents;
    return p.wholesale_set === 0 ? null : p.wholesale_cents;
  }
  const mult = (p?: PosProduct) => Math.max(1, p?.stock_multiplier || 1);

  const globalRules = useMemo(() => effectiveRules(printSettings.data?.freeIssueRules, products), [printSettings.data, products]);
  const rules = useMemo(
    () => rulesForCustomer(globalRules, customer?.special_free_issue_rules, special),
    [globalRules, customer?.special_free_issue_rules, special],
  );
  // Cart key = "variantId|priceType" so one bill can hold the same item at retail AND wholesale.
  const keyOf = (v: string, pt: Mode) => `${v}|${pt}`;
  const lines = useMemo(() => Object.entries(cart).filter(([, n]) => n > 0).map(([key, quantity]) => {
    const [variantId, pt] = key.split('|');
    return { key, variantId, pt: ((pt as Mode) || mode) as Mode, quantity };
  }), [cart, mode]);
  const perVariant = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of lines) m.set(l.variantId, (m.get(l.variantId) || 0) + l.quantity);
    return [...m].map(([variantId, quantity]) => ({ variantId, quantity }));
  }, [lines]);
  // Free issue only for retail / special lines — wholesale items never get free packets.
  const freeBase = useMemo(() => {
    const m = new Map<string, number>();
    for (const l of lines) if (l.pt !== 'wholesale') m.set(l.variantId, (m.get(l.variantId) || 0) + l.quantity);
    return [...m].map(([variantId, quantity]) => ({ variantId, quantity }));
  }, [lines]);
  const free = useMemo(() => (applyFree ? freeForLines(freeBase, rules) : new Map<string, number>()), [applyFree, freeBase, rules]);

  const calc = useMemo(() => {
    let subtotal = 0, freeCount = 0;
    const freeGiven = new Set<string>();
    const rows = lines.map((l) => {
      const p = byId.get(l.variantId)!;
      const u = p ? unit(p, l.pt) : null;
      // Free issue counted on the item's total qty; shown once, on its first line.
      const f = l.pt === 'wholesale' || freeGiven.has(l.variantId) ? 0 : free.get(l.variantId) || 0;
      if (l.pt !== 'wholesale') freeGiven.add(l.variantId);
      freeCount += f;
      const gross = (u ?? 0) * l.quantity;
      subtotal += gross;
      const total = (perVariant.find((x) => x.variantId === l.variantId)?.quantity || 0) + (free.get(l.variantId) || 0);
      const need = total * mult(p);
      const have = stockOf.get(l.variantId) ?? 0;
      return { ...l, p, unit: u, free: f, gross, need, have, short: need > have };
    });
    const discount = Math.min(subtotal, discValue ? (discType === 'percent' ? Math.round((subtotal * Math.min(100, Number(discValue) || 0)) / 100) : cents(discValue)) : 0);
    const total = subtotal - discount;
    return { rows, subtotal, discount, total, freeCount, units: lines.reduce((a, l) => a + l.quantity, 0) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, perVariant, byId, free, stockOf, discType, discValue, mode, specialPrice]);

  const fullCreditOk = customer ? (customer.allow_full_credit ?? (policy.data?.allowFullCredit !== false ? 1 : 0)) === 1 : false;
  const defaultDays = (policy.data as { defaultCreditDays?: number } | undefined)?.defaultCreditDays ?? 30;
  const creditDays = customer ? customer.credit_days || defaultDays : 0;
  const minUpfront = !policy.data || policy.data.minUpfrontType === 'none' ? 0 : policy.data.minUpfrontType === 'percent' ? Math.ceil((calc.total * policy.data.minUpfrontValue) / 100) : Math.min(policy.data.minUpfrontValue, calc.total);
  const paid = payMode === 'cash' ? calc.total : payMode === 'credit' ? 0 : Math.min(calc.total, cents(cashGiven));
  const balance = calc.total - paid;
  const creditBlocked = !!customer && balance > 0 && !creditDays;
  const problems = [
    !customer && 'Select a shop',
    !calc.rows.length && 'Add products',
    calc.rows.some((r) => r.unit === null) && 'A product has no price set for this price type',
    calc.rows.some((r) => r.short) && 'Not enough stock for a product',
    creditBlocked && 'This shop has no credit — take full payment',
    customer && balance > 0 && !(customer.credit_limit_cents && customer.credit_limit_cents > 0) && 'This shop has no credit limit — ' + (admin ? 'tap “Set credit” above' : 'ask the admin to set one'),
    payMode === 'credit' && customer && !fullCreditOk && 'Full credit is not allowed for this shop',
    payMode === 'partial' && paid < minUpfront && customer?.allow_full_credit !== 1 && `Minimum payment now is ${money(minUpfront)}`,
  ].filter(Boolean) as string[];

  /** Bill price-type switch: move every line to that price type. */
  function switchAll(m: Mode) {
    setMode(m);
    setCart((c) => {
      const next: Record<string, number> = {};
      for (const [k, n] of Object.entries(c)) { const v = k.split('|')[0]; next[keyOf(v, m)] = (next[keyOf(v, m)] || 0) + n; }
      return next;
    });
  }
  function setQty(id: string, n: number) {
    setCart((c) => {
      const next = { ...c };
      if (n <= 0) delete next[id];
      else next[id] = Math.min(100000, Math.floor(n));
      return next;
    });
  }
  function reset() {
    setCart({});
    setDiscValue('');
    setCashGiven('');
    setNote('');
    setPayMode('cash');
    setConfirmClear(false);
    setError('');
  }
  function hold() {
    if (!calc.rows.length) return;
    const h: Held = { id: idempotency().slice(0, 12), owner: userId, at: new Date().toISOString(), customerId, mode, cart, note };
    const next = [h, ...held];
    writeHeld([h, ...readHeld().filter((x) => x.owner && x.owner !== userId), ...held]);
    setHeld(next);
    reset();
    toast('Bill held · බිල්පත තාවකාලිකව තබා ඇත (stock not deducted)');
  }
  function resume(h: Held) {
    setCustomer(h.customerId);
    setTimeout(() => { setMode(h.mode); setCart(Object.fromEntries(Object.entries(h.cart).map(([k, n]) => [k.includes('|') ? k : keyOf(k, h.mode), n]))); setNote(h.note); }, 0);
    const next = held.filter((x) => x.id !== h.id);
    writeHeld(readHeld().filter((x) => x.id !== h.id));
    setHeld(next);
  }

  async function complete() {
    if (problems.length || busy || !customer) return;
    setBusy(true);
    setError('');
    try {
      const items = calc.rows.map((r) => {
        const priceType = r.pt;
        return r.free > 0
          ? { variantId: r.variantId, quantity: r.quantity + r.free, priceType, discount: { type: 'fixed' as const, value: (r.unit ?? 0) * r.free } }
          : { variantId: r.variantId, quantity: r.quantity, priceType };
      });
      const body = {
        customerId,
        warehouseId,
        invoiceDate: today(),
        items,
        invoiceDiscount: calc.discount > 0 ? (discType === 'percent' ? { type: 'percent', value: Math.round(Math.min(100, Number(discValue) || 0) * 100) } : { type: 'fixed', value: calc.discount }) : undefined,
        amountPaidCents: paid,
        paymentMethod: payMode === 'credit' ? 'credit' : method,
        paymentTerms: payMode === 'cash' ? 'Cash' : payMode === 'credit' ? 'Full credit' : 'Cash + credit',
        dueAt: null,
        notes: freeNote(calc.rows.filter((r) => r.free > 0).map((r) => ({ name: `${r.p.name} · ${r.p.label}`, quantity: r.free })), note),
        terms: '',
        idempotencyKey: idempotency(),
      };
      const result = await api<{ id: string }>('/billing/invoices', { method: 'POST', body: JSON.stringify(body) });
      await client.invalidateQueries();
      reset();
      setSheet(false);
      onPosted(result.id);
    } catch (e) {
      if ((e as Error)?.name === 'OfflineQueuedError') { toast((e as Error).message); reset(); setSheet(false); }
      else { setError((e as Error).message); toast((e as Error).message); }
    } finally {
      setBusy(false);
    }
  }

  const custList = useMemo(() => {
    const s = custSearch.trim().toLowerCase();
    return customers.filter((c) => !s || `${c.shop_name} ${c.owner_name || ''} ${c.phone || ''} ${c.area_name || ''}`.toLowerCase().includes(s)).slice(0, 200);
  }, [customers, custSearch]);

  const cartPanel = (
    <aside className="pos-cart" aria-label="Invoice">
      <div className="pos-cart-head">
        <h3><ShoppingCart size={18} /> Bill · බිල්පත</h3>
        <span className="muted">{calc.units} items</span>
        <button type="button" className="secondary small pos-sheet-close" onClick={() => setSheet(false)} aria-label="Close"><X size={16} /></button>
      </div>

      <section className="pos-sec pos-sec-customer">
        <label className="pos-label"><Users size={14} /> Shop · කඩය</label>
        <input className="pos-cust-search" placeholder="Search shop / owner / phone…" value={custSearch} onChange={(e) => setCustSearch(e.target.value)} />
        <select value={customerId} onChange={(e) => setCustomer(e.target.value)} aria-label="Shop">
          <option value="">Select a shop · කඩය තෝරන්න</option>
          {custList.map((c) => <option key={c.id} value={c.id}>{c.is_special ? '★ ' : ''}{c.shop_name}{c.owner_name ? ` — ${c.owner_name}` : ''}{c.area_name ? ` · ${c.area_name}` : ''}</option>)}
        </select>
        {customer && (
          <div className="pos-cust-info">
            {special && <span className="pos-badge gold"><Crown size={12} /> Special Customer{pack ? ` · ${pack.name}` : ' · no package'}</span>}
            <span className="area-badge">📍 {customer.area_name || 'No route'}</span>
            <span className="muted">{customer.credit_days ? `Credit ${customer.credit_days} days` : creditDays ? `Credit ${creditDays} days (default)` : 'Cash only (no credit)'} · Limit {money(customer.credit_limit_cents || 0)}</span>
            {admin && <QuickCredit key={customer.id} customer={customer} defaultDays={creditDays} />}
          </div>
        )}
      </section>

      <section className="pos-sec pos-sec-price" aria-label="Price type">
        <label className="pos-label"><Tag size={14} /> Price type · මිල වර්ගය</label>
        <div className="pos-pricetype" role="radiogroup" aria-label="Price type">
          {(['wholesale', 'retail', 'special'] as Mode[]).map((m) => (
            <button type="button" key={m} role="radio" aria-checked={mode === m} className={`pt-${m} ${mode === m ? 'on' : ''}`} disabled={m === 'special' && !special} title={m === 'special' && !special ? 'Choose a Special Customer to use package prices' : undefined} onClick={() => setMode(m)}>
              {m === 'special' ? <><Crown size={13} /> Special</> : m === 'retail' ? 'Retail' : 'Wholesale'}
            </button>
          ))}
        </div>
        <small className="muted">{mode === 'special' ? `Package prices${pack ? ` · ${pack.name}` : ''} (items not in the package use wholesale)` : mode === 'retail' ? 'New items are added at RETAIL price. Items already in the bill keep their own price.' : 'New items are added at WHOLESALE price. Items already in the bill keep their own price.'}</small>
      </section>

      <div className="pos-lines">
        {!calc.rows.length && <p className="muted pos-empty">Tap products to add them. · නිෂ්පාදන තෝරන්න.</p>}
        {calc.rows.map((r) => (
          <div key={r.key} className={`pos-line ${r.short ? 'short' : ''}`}>
            <div className="pos-line-name">
              <b>{r.p?.name}</b>
              <small>{r.p?.label} · {r.unit === null ? <em className="pos-noprice">Price not set</em> : <span className={`hl-chip pt-chip-${r.pt}`}>{r.pt === 'special' ? '★ Special ' : r.pt === 'retail' ? 'R ' : 'W '}{money(r.unit)}</span>}{mult(r.p) > 1 ? ` · 1 = ${mult(r.p)} stock` : ''}</small>
              {r.p && r.pt !== 'special' && (() => {
                const o: Mode = r.pt === 'retail' ? 'wholesale' : 'retail';
                const ou = unit(r.p, o);
                if (ou === null) return null;
                const ok2 = keyOf(r.variantId, o);
                return (
                  <span className="pos-line-alt">
                    <button type="button" className={`pt-chip-${o}`} onClick={() => setQty(ok2, (cart[ok2] || 0) + 1)}><Plus size={12} /> Add {o === 'retail' ? 'Retail' : 'Wholesale'} {money(ou)}</button>
                    <button type="button" className="swap" onClick={() => setCart((c) => { const n = { ...c }; const q = n[r.key] || 0; delete n[r.key]; n[ok2] = (n[ok2] || 0) + q; return n; })}>⇄ Change to {o === 'retail' ? 'Retail' : 'Wholesale'}</button>
                  </span>
                );
              })()}
              {r.free > 0 && <small className="pos-free"><Gift size={11} /> + {r.free} free issue</small>}
              {r.short && <small className="pos-short">Stock {r.have}, needs {r.need}</small>}
            </div>
            <div className="pos-stepper">
              <button type="button" onClick={() => setQty(r.key, r.quantity - 1)} aria-label="Less"><Minus size={14} /></button>
              <input inputMode="numeric" value={r.quantity} onChange={(e) => setQty(r.key, Number(e.target.value.replace(/\D/g, '')) || 0)} aria-label="Quantity" />
              <button type="button" onClick={() => setQty(r.key, r.quantity + 1)} aria-label="More"><Plus size={14} /></button>
            </div>
            <b className="pos-line-amt">{money(r.gross)}</b>
            <button type="button" className="pos-line-del" onClick={() => setQty(r.key, 0)} aria-label="Remove"><Trash2 size={14} /></button>
          </div>
        ))}
      </div>

      <section className="pos-sec pos-sec-free">
        <label className="check-field"><input type="checkbox" checked={applyFree} onChange={(e) => setApplyFree(e.target.checked)} /> <Gift size={14} /> Free issue auto (50/100/200 g, retail only — wholesale නැත) · {calc.freeCount} free</label>
      </section>
      <section className="pos-sec pos-sec-discount">
        <label className="pos-label"><Tag size={14} /> Discount · වට්ටම{special && customer?.special_discount_type !== 'none' ? ' (special customer)' : ''}</label>
        <div className="pos-row">
          <select value={discType} onChange={(e) => setDiscType(e.target.value as 'fixed' | 'percent')} aria-label="Discount type"><option value="fixed">Rs</option><option value="percent">%</option></select>
          <input inputMode="decimal" placeholder="0" value={discValue} disabled={!admin && discountRule.data?.repDiscountAllowed === false && !(special && customer?.special_discount_type !== 'none')} onChange={(e) => setDiscValue(e.target.value.replace(/[^\d.]/g, ''))} aria-label="Discount" />
        </div>
        {!admin && discountRule.data && (
          <p className="muted small">{discountRule.data.repDiscountAllowed ? `Max discount for reps: ${discountRule.data.repMaxPercent}%` : 'Discounts need admin approval (special customers keep their saved discount).'}</p>
        )}
      </section>

      <div className="pos-totals">
        <div><span>Subtotal</span><b>{money(calc.subtotal)}</b></div>
        {calc.discount > 0 && <div className="disc"><span>Discount</span><b>− {money(calc.discount)}</b></div>}
        <div className="grand"><span>Total · මුළු</span><b>{money(calc.total)}</b></div>
        {calc.total > 0 && <div className="cash"><span>Cash now · මුදල්</span><b>{money(paid)}</b></div>}
        {calc.total > 0 && balance > 0 && <div className="credit"><span>Credit · ණය</span><b>{money(balance)}</b></div>}
      </div>

      <section className="pos-sec pos-sec-pay">
        <div className="pos-paymodes" role="radiogroup" aria-label="Payment">
          <button type="button" role="radio" aria-checked={payMode === 'cash'} className={`pm-cash ${payMode === 'cash' ? 'on' : ''}`} onClick={() => setPayMode('cash')}><Banknote size={15} />Full cash</button>
          <button type="button" role="radio" aria-checked={payMode === 'partial'} className={`pm-partial ${payMode === 'partial' ? 'on' : ''}`} disabled={!customer || !creditDays} onClick={() => setPayMode('partial')}><CreditCard size={15} />Cash + credit</button>
          <button type="button" role="radio" aria-checked={payMode === 'credit'} className={`pm-credit ${payMode === 'credit' ? 'on' : ''}`} disabled={!customer || !creditDays || !fullCreditOk} onClick={() => setPayMode('credit')}><CreditCard size={15} />Full credit</button>
        </div>
        {payMode !== 'credit' && (
          <div className="pos-row">
            <select value={method} onChange={(e) => setMethod(e.target.value as 'cash' | 'bank')} aria-label="Method"><option value="cash">Cash</option><option value="bank">Bank</option></select>
            {payMode === 'partial' && <input inputMode="decimal" placeholder={`Cash received${minUpfront ? ` (min ${money(minUpfront)})` : ''}`} value={cashGiven} onChange={(e) => setCashGiven(e.target.value.replace(/[^\d.]/g, ''))} aria-label="Cash received" />}
          </div>
        )}
        {balance > 0 && <div className="pos-balance"><span>Credit balance · ණය</span><b>{money(balance)}</b></div>}
        <input className="pos-note" placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
      </section>

      {(error || problems.length > 0) && calc.rows.length > 0 && <p className="pos-problem">{error || problems[0]}</p>}
      <div className="pos-actions">
        {!confirmClear ? (
          <button type="button" className="secondary" disabled={!calc.rows.length} onClick={() => setConfirmClear(true)}><Trash2 size={15} /> Clear</button>
        ) : (
          <button type="button" className="danger" onClick={reset}><Check size={15} /> Clear bill?</button>
        )}
        <button type="button" className="secondary" disabled={!calc.rows.length} onClick={hold}><PauseCircle size={15} /> Hold</button>
        <button type="button" className="primary pos-complete" disabled={!!problems.length || busy} onClick={complete}>
          <Check size={17} /> {busy ? 'Saving…' : `Complete · ${money(calc.total)}`}
        </button>
      </div>
      {held.length > 0 && (
        <div className="pos-held">
          <span className="muted">Held bills:</span>
          {held.map((h) => (
            <button type="button" key={h.id} className="secondary small" onClick={() => resume(h)}>
              <PlayCircle size={13} /> {customers.find((c) => c.id === h.customerId)?.shop_name || 'No shop'} · {Object.keys(h.cart).length}
            </button>
          ))}
        </div>
      )}
    </aside>
  );

  return (
    <div className="pos">
      <div className="pos-main">
        <div className="pos-top">
          <div className="pos-search"><Search size={16} /><input placeholder="Search name, SKU or weight (e.g. 100g)…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search products" /></div>
          <div className="pos-row pos-top-opts">
            <div className="pos-modes" role="radiogroup" aria-label="Price type">
              {(['wholesale', 'retail', ...(special ? ['special'] : [])] as Mode[]).map((m) => (
                <button type="button" key={m} role="radio" aria-checked={mode === m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)}>
                  {m === 'special' ? <><Crown size={13} /> Special</> : m === 'retail' ? 'Retail' : 'Wholesale'}
                </button>
              ))}
            </div>
            {warehouses.length > 1 && (
              <select value={warehouseId} onChange={(e) => setWarehouse(e.target.value)} aria-label="Stock location">
                {warehouses.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
            )}
          </div>
        </div>
        <div className="pos-cats" role="tablist" aria-label="Categories">
          {categories.map((c, ci) => {
            const items = products.filter((p) => c === 'All' || (p.category || 'Other') === c);
            const inStock = items.filter((p) => (stockOf.get(p.variant_id) ?? 0) > 0).length;
            return (
              <button type="button" key={c} role="tab" aria-selected={cat === c} className={cat === c ? 'on' : ''} style={{ '--cc': CAT_COLORS[ci % CAT_COLORS.length] } as React.CSSProperties} onClick={() => setCat(c)}>
                <span className="pos-cat-icon"><Package size={16} /></span>
                <span><b>{c === 'All' ? 'All products' : c}</b><small>{items.length} items · {inStock} in stock</small></span>
              </button>
            );
          })}
        </div>
        <div className="pos-grid">
          {shown.map((p) => {
            const k = keyOf(p.variant_id, mode), u = unit(p), n = cart[k] || 0, st = stockOf.get(p.variant_id) ?? 0, m = mult(p);
            const other: Mode = mode === 'retail' ? 'wholesale' : 'retail';
            const ou = unit(p, other), ok = keyOf(p.variant_id, other), on = cart[ok] || 0;
            return (
              <div key={p.variant_id} className={`pos-card ${n ? 'in' : ''} ${st <= 0 ? 'out' : ''}`}>
                <button type="button" className="pos-card-img" onClick={() => u !== null && setQty(k, n + 1)} disabled={u === null} aria-label={`Add ${p.name} ${p.label}`}>
                  {p.image_url ? <img src={productImage(p.image_url)} alt="" loading="lazy" decoding="async" /> : <Package size={36} />}
                  {n > 0 && <span className="pos-card-count">{n}</span>}
                </button>
                <div className="pos-card-body">
                  <b className="pos-card-name" title={p.name}>{p.name}</b>
                  <div className="pos-card-tags">
                    <span className="pos-tag weight">{p.label}</span>
                    {p.sku && <span className="pos-tag sku">{p.sku}</span>}
                    {m > 1 && <span className="pos-tag mult">×{m}</span>}
                  </div>
                  <div className={`pos-card-price pt-${mode}`}>
                    <span className="pos-price-type">{mode === 'special' ? '★ Special' : mode === 'retail' ? 'Retail' : 'Wholesale'}</span>
                    {u === null ? <em className="pos-noprice">Price not set</em> : <b>{money(u)}</b>}
                    {mode !== 'retail' && p.retail_set !== 0 && <small>Retail {money(p.retail_cents)}</small>}
                  </div>
                  <span className={`pos-card-stock ${st <= 0 ? 'none' : st <= 10 ? 'low' : 'ok'}`}>{st <= 0 ? 'Out of stock' : `In stock ${st}`}{m > 1 && st > 0 ? ` · ${Math.floor(st / m)} sellable` : ''}</span>
                  <div className="pos-stepper sm">
                    <button type="button" onClick={() => setQty(k, n - 1)} disabled={!n} aria-label="Less"><Minus size={13} /></button>
                    <input inputMode="numeric" value={n || ''} placeholder="0" disabled={u === null} onChange={(e) => setQty(k, Number(e.target.value.replace(/\D/g, '')) || 0)} aria-label="Quantity" />
                    <button type="button" onClick={() => setQty(k, n + 1)} disabled={u === null} aria-label="More"><Plus size={13} /></button>
                  </div>
                  {ou !== null && (
                    <button type="button" className={`pos-add-other pt-chip-${other}`} onClick={() => setQty(ok, on + 1)} aria-label={`Add at ${other} price`}>
                      <Plus size={13} /> {other === 'retail' ? 'Retail' : 'Wholesale'} {money(ou)}{on ? ` · ${on}` : ''}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          {!shown.length && <p className="muted">No products found.</p>}
        </div>
      </div>
      <div className={`pos-cart-wrap ${sheet ? 'open' : ''}`}>{cartPanel}</div>
      <button type="button" className="pos-mobile-bar" onClick={() => setSheet(true)} aria-label="Open bill">
        <span><ShoppingCart size={17} /> {calc.units} items{calc.freeCount ? ` + ${calc.freeCount} free` : ''}</span>
        <b>{money(calc.total)}</b>
        <ChevronUp size={18} />
      </button>
    </div>
  );
}
