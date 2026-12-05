'use client';
// Sales summary: what was sold, to which shop, free issues and collections for a
// day or any period (week, month, up to 6 months). Reps see only their own sales.
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronLeft, ChevronRight, Download, Gift, Package, ReceiptText, Store, TrendingDown, TrendingUp, Wallet } from 'lucide-react';
import { api, money } from '@/lib/api';
import { useAreas } from '@/components/area-picker';
import { savePdfDoc, toast } from '@/lib/native';

type Summary = {
  from: string; to: string; days: number;
  totals: {
    invoices: number; shops: number; totalCents: number; discountCents: number; paidAtBillingCents: number; creditCents: number;
    units: number; freeUnits: number; soldUnits: number; grossProfitCents: number; collectedCents: number; oldDebtCollectedCents: number;
    byMethod: Record<string, number>; returns: { n: number; total_cents: number }; voidedInvoices: number;
  };
  previous: { from: string; to: string; invoices: number; totalCents: number };
  products: Array<{ variantId: string; product: string; label: string; soldQty: number; freeQty: number; totalQty: number; amountCents: number; shops: number }>;
  shops: Array<{ customerId: string; shopName: string; totalCents: number; paidCents: number; invoices: Array<{ id: string; number: string; at: string; totalCents: number; paidCents: number; rep: string }>; items: Array<{ product: string; label: string; soldQty: number; freeQty: number; amountCents: number }> }>;
  reps: Array<{ repId: string; name: string; invoices: number; totalCents: number; paidCents: number; shops: number }>;
  byDay: Array<{ date: string; invoices: number; totalCents: number; paidCents: number; units: number }>;
  payments: Array<{ id: string; created_at: string; amount_cents: number; method: string; number: string; shop_name: string }>;
};

const TZ = 'Asia/Colombo';
const ymd = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: TZ });
const today = () => ymd(new Date());
const addDays = (s: string, n: number) => {
  const d = new Date(`${s}T12:00:00+05:30`);
  d.setUTCDate(d.getUTCDate() + n);
  return ymd(d);
};
const nice = (s: string) => new Date(`${s}T12:00:00+05:30`).toLocaleDateString('en-GB', { timeZone: TZ, day: '2-digit', month: 'short', year: 'numeric' });
const hm = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
const dm = (iso: string) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: '2-digit', month: 'short' }).format(new Date(iso));

function monthStart(s: string, back = 0) {
  const [y, m] = s.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 - back, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
}
function weekStart(s: string) {
  const d = new Date(`${s}T12:00:00+05:30`);
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  return addDays(s, -dow);
}

const PRESETS: Array<{ id: string; label: string; range: () => [string, string] }> = [
  { id: 'day', label: 'Day · දිනය', range: () => [today(), today()] },
  { id: 'week', label: 'This week · මේ සතිය', range: () => [weekStart(today()), today()] },
  { id: 'lastweek', label: 'Last week · පසුගිය සතිය', range: () => [addDays(weekStart(today()), -7), addDays(weekStart(today()), -1)] },
  { id: 'month', label: 'This month · මේ මාසය', range: () => [monthStart(today()), today()] },
  { id: 'lastmonth', label: 'Last month · පසුගිය මාසය', range: () => [monthStart(today(), 1), addDays(monthStart(today()), -1)] },
  ...[2, 3, 4, 5, 6].map((n) => ({ id: `m${n}`, label: `${n} months · මාස ${n}`, range: (): [string, string] => [monthStart(today(), n - 1), today()] })),
  { id: 'custom', label: 'Custom · තෝරන්න', range: () => [addDays(today(), -6), today()] },
];

function Tile({ icon, label, value, sub, tone }: { icon: React.ReactNode; label: string; value: string; sub?: React.ReactNode; tone?: 'good' | 'bad' }) {
  return (
    <div className={`panel ss-tile ${tone || ''}`}>
      <span className="ss-tile-label">{icon}{label}</span>
      <b>{value}</b>
      {sub && <small>{sub}</small>}
    </div>
  );
}

export function SalesSummary({ admin, reps }: { admin: boolean; reps: Array<{ id: string; name: string }> }) {
  const [preset, setPreset] = useState('day');
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const [rep, setRep] = useState('');
  const [openShop, setOpenShop] = useState<string | null>(null);
  const [showPayments, setShowPayments] = useState(false);
  const [view, setView] = useState<'sales' | 'stock' | 'routes'>('sales');
  const [area, setArea] = useState('');
  const areas = useAreas();
  const [shop, setShop] = useState('');
  const [category, setCategory] = useState('');
  const [payStatus, setPayStatus] = useState('');
  const cats = useQuery({ queryKey: ['categories'], queryFn: () => api<Array<{ id: string; name: string }>>('/categories') });
  const shops = useQuery({ queryKey: ['customers'], queryFn: () => api<Array<{ id: string; shop_name: string }>>('/customers') });
  const qs = `from=${from}&to=${to}${rep ? `&repId=${encodeURIComponent(rep)}` : ''}${shop ? `&customerId=${encodeURIComponent(shop)}` : ''}${category ? `&categoryId=${encodeURIComponent(category)}` : ''}${payStatus ? `&paymentStatus=${payStatus}` : ''}${area ? `&areaId=${encodeURIComponent(area)}` : ''}`;
  const q = useQuery({
    queryKey: ['sales-summary', qs],
    queryFn: () => api<Summary>(`/sales-summary?${qs}`),
    enabled: view === 'sales',
  });
  const routeRep = useQuery({
    queryKey: ['area-report', from, to],
    queryFn: () => api<{ rows: RouteRow[] }>(`/area-report?from=${from}&to=${to}`),
    enabled: view === 'routes',
  });
  const stock = useQuery({
    queryKey: ['stock-summary', from, to],
    queryFn: () => api<StockSummary>(`/stock-summary?from=${from}&to=${to}`),
    enabled: view === 'stock',
  });
  const d = q.data;
  const single = from === to;
  function choose(id: string) {
    setPreset(id);
    const p = PRESETS.find((x) => x.id === id)!;
    const [a, b] = p.range();
    setFrom(a);
    setTo(b);
  }
  const shift = (n: number) => {
    setFrom(addDays(from, n));
    setTo(addDays(to, n));
  };
  const change = d && d.previous.totalCents ? ((d.totals.totalCents - d.previous.totalCents) / d.previous.totalCents) * 100 : null;
  const maxDay = useMemo(() => Math.max(1, ...(d?.byDay || []).map((x) => x.totalCents)), [d]);

  async function downloadPdf() {
    if (!d) return;
    try {
      const { jsPDF } = await import('jspdf');
      const pdf = new jsPDF({ unit: 'mm', format: 'a4' });
      let y = 14;
      const line = (t: string, size = 10, bold = false, x = 12) => {
        if (y > 282) { pdf.addPage(); y = 14; }
        pdf.setFont('helvetica', bold ? 'bold' : 'normal');
        pdf.setFontSize(size);
        pdf.text(t, x, y);
        y += size * 0.5;
      };
      const row = (cols: string[], xs: number[], bold = false) => {
        if (y > 282) { pdf.addPage(); y = 14; }
        pdf.setFont('helvetica', bold ? 'bold' : 'normal');
        pdf.setFontSize(9);
        cols.forEach((c, i) => pdf.text(c, xs[i], y, { align: i === 0 ? 'left' : 'right' }));
        y += 5;
      };
      const rs = (c: number) => `Rs ${(c / 100).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      line('Sales summary', 16, true);
      line(single ? nice(from) : `${nice(from)} - ${nice(to)}`, 10);
      if (rep) line(`Sales rep: ${reps.find((r) => r.id === rep)?.name || ''}`, 10);
      y += 2;
      const t = d.totals;
      [['Total sales', rs(t.totalCents)], ['Bills / shops', `${t.invoices} / ${t.shops}`], ['Units sold', `${t.soldUnits} + ${t.freeUnits} free`], ['Paid at billing', rs(t.paidAtBillingCents)], ['On credit', rs(t.creditCents)], ['Collections (all payments)', rs(t.collectedCents)], ['Returns', rs(t.returns.total_cents)]].forEach(([a, b]) => row([a, b], [12, 100]));
      y += 3;
      line('Products', 12, true);
      row(['Product', 'Sold', 'Free', 'Total', 'Amount'], [12, 130, 150, 170, 198], true);
      d.products.forEach((p) => row([`${p.product} · ${p.label}`.slice(0, 60), String(p.soldQty), String(p.freeQty), String(p.totalQty), rs(p.amountCents)], [12, 130, 150, 170, 198]));
      y += 3;
      line('Shops', 12, true);
      d.shops.forEach((s) => {
        row([s.shopName.slice(0, 50), `${s.invoices.length} bill(s)`, rs(s.totalCents)], [12, 160, 198], true);
        s.items.forEach((i) => row([`   ${i.product} · ${i.label}`.slice(0, 60), `${i.soldQty}${i.freeQty ? ` + ${i.freeQty} free` : ''}`, rs(i.amountCents)], [12, 160, 198]));
      });
      if (admin && d.reps.length > 1) {
        y += 3;
        line('Sales reps', 12, true);
        d.reps.forEach((r) => row([r.name, `${r.invoices} bills`, rs(r.totalCents)], [12, 160, 198]));
      }
      await savePdfDoc(pdf, `sales-summary-${from}${single ? '' : `_to_${to}`}.pdf`);
    } catch (e) {
      toast((e as Error).message);
    }
  }

  return (
    <div className="ss">
      <div className="panel ss-controls">
        <div className="ss-presets" role="tablist" aria-label="Period">
          {PRESETS.map((p) => (
            <button key={p.id} type="button" className={preset === p.id ? 'active' : ''} onClick={() => choose(p.id)}>
              {p.label}
            </button>
          ))}
        </div>
        <div className="ss-dates">
          {preset === 'day' ? (
            <>
              <button type="button" className="secondary small" aria-label="Previous day" onClick={() => shift(-1)}><ChevronLeft size={16} /></button>
              <label>
                Date · දිනය
                <input type="date" value={from} max={today()} onChange={(e) => { const v = e.target.value || today(); setFrom(v); setTo(v); }} />
              </label>
              <button type="button" className="secondary small" aria-label="Next day" disabled={from >= today()} onClick={() => shift(1)}><ChevronRight size={16} /></button>
            </>
          ) : (
            <>
              <label>From · සිට<input type="date" value={from} max={to} onChange={(e) => { setPreset('custom'); setFrom(e.target.value || from); }} /></label>
              <label>To · දක්වා<input type="date" value={to} min={from} max={today()} onChange={(e) => { setPreset('custom'); setTo(e.target.value || to); }} /></label>
            </>
          )}
          {admin && (
            <label>
              Sales rep · නියෝජිතයා
              <select value={rep} onChange={(e) => setRep(e.target.value)}>
                <option value="">All · සියල්ල</option>
                {reps.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
              </select>
            </label>
          )}
          {view === 'sales' && (
            <>
              <label>
                Shop · කඩය
                <select value={shop} onChange={(e) => setShop(e.target.value)}>
                  <option value="">All · සියල්ල</option>
                  {(shops.data || []).map((x) => <option key={x.id} value={x.id}>{x.shop_name}</option>)}
                </select>
              </label>
              <label>
                Route · ප්‍රදේශය
                <select value={area} onChange={(e) => setArea(e.target.value)}>
                  <option value="">All · සියල්ල</option>
                  {(areas.data || []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </label>
              <label>
                Category · වර්ගය
                <select value={category} onChange={(e) => setCategory(e.target.value)}>
                  <option value="">All · සියල්ල</option>
                  {(cats.data || []).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </label>
              <label>
                Payment · ගෙවීම
                <select value={payStatus} onChange={(e) => setPayStatus(e.target.value)}>
                  <option value="">All · සියල්ල</option>
                  <option value="paid">Paid · ගෙවා ඇත</option>
                  <option value="partial">Partial · කොටසක්</option>
                  <option value="unpaid">Unpaid · ණය</option>
                </select>
              </label>
            </>
          )}
          <button type="button" className="secondary" onClick={downloadPdf} disabled={!d || view !== 'sales'}>
            <Download size={15} /> PDF
          </button>
        </div>
        <p className="muted ss-period">{single ? nice(from) : `${nice(from)} – ${nice(to)} · ${d?.days ?? ''} days`}</p>
      </div>

      <div className="tabs-inline" role="tablist">
        <button type="button" className={view === 'sales' ? '' : 'secondary'} onClick={() => setView('sales')}>Sales · විකුණුම්</button>
        <button type="button" className={view === 'routes' ? '' : 'secondary'} onClick={() => setView('routes')}>By route · ප්‍රදේශ අනුව</button>
        <button type="button" className={view === 'stock' ? '' : 'secondary'} onClick={() => setView('stock')}>Stock balance · තොග ශේෂය</button>
      </div>

      {view === 'stock' && <StockBalance q={stock} />}
      {view === 'routes' && <RouteReport q={routeRep} />}
      {view === 'sales' && q.isLoading && <div className="panel muted">Loading… · පූරණය වෙමින්…</div>}
      {view === 'sales' && q.error && <div className="error">{(q.error as Error).message}</div>}

      {view === 'sales' && d && (
        <>
          <div className="ss-tiles">
            <Tile
              icon={<ReceiptText size={15} />}
              label="Total sales · මුළු විකුණුම්"
              value={money(d.totals.totalCents)}
              tone={change == null ? undefined : change >= 0 ? 'good' : 'bad'}
              sub={change == null ? `${d.totals.invoices} bills` : <>{change >= 0 ? <TrendingUp size={12} /> : <TrendingDown size={12} />} {change >= 0 ? '+' : ''}{change.toFixed(0)}% vs previous ({money(d.previous.totalCents)})</>}
            />
            <Tile icon={<Store size={15} />} label="Bills · Shops" value={`${d.totals.invoices} · ${d.totals.shops}`} sub={d.totals.voidedInvoices ? `${d.totals.voidedInvoices} deleted bill(s) not counted` : 'බිල්පත් · කඩ'} />
            <Tile icon={<Package size={15} />} label="Units · ඒකක" value={`${d.totals.soldUnits}`} sub={`+ ${d.totals.freeUnits} free · මුළු ${d.totals.units}`} />
            <Tile icon={<Gift size={15} />} label="Free issue · නොමිලේ" value={`${d.totals.freeUnits} pcs`} sub={d.totals.discountCents ? `Discounts ${money(d.totals.discountCents)}` : undefined} />
            <Tile icon={<Wallet size={15} />} label="Paid at billing · ගෙවූ" value={money(d.totals.paidAtBillingCents)} sub={`Credit · ණය ${money(d.totals.creditCents)}`} />
            <Tile
              icon={<Wallet size={15} />}
              label="Collections · එකතු කළ"
              value={money(d.totals.collectedCents)}
              sub={[...Object.entries(d.totals.byMethod).map(([k, v]) => `${k} ${money(v)}`), d.totals.oldDebtCollectedCents ? `old dues ${money(d.totals.oldDebtCollectedCents)}` : ''].filter(Boolean).join(' · ') || 'no payments'}
            />
            {admin && <Tile icon={<TrendingUp size={15} />} label="Gross profit (est.)" value={money(d.totals.grossProfitCents)} sub="sales − product cost" />}
            {!!d.totals.returns.n && <Tile icon={<TrendingDown size={15} />} label="Returns · ආපසු" value={money(d.totals.returns.total_cents)} sub={`${d.totals.returns.n} credit note(s)`} tone="bad" />}
          </div>

          {!d.totals.invoices && !d.totals.units && (
            <div className="panel muted">No sales in this period. · මෙම කාලයේ විකුණුම් නැත.</div>
          )}

          {d.byDay.length > 1 && (
            <section className="panel">
              <div className="panel-head"><h3>Day by day · දිනෙන් දින</h3></div>
              <div className="ss-days">
                {d.byDay.map((x) => (
                  <button type="button" key={x.date} className="ss-day" onClick={() => { setPreset('day'); setFrom(x.date); setTo(x.date); }} title="Open this day">
                    <span>{nice(x.date)}</span>
                    <i style={{ width: `${Math.max(3, (x.totalCents / maxDay) * 100)}%` }} />
                    <b>{money(x.totalCents)}</b>
                    <small>{x.invoices} bills · {x.units} units</small>
                  </button>
                ))}
              </div>
            </section>
          )}

          {!!d.products.length && (
            <section className="panel">
              <div className="panel-head"><h3>Products · නිෂ්පාදන (මොනවද ගියේ)</h3></div>
              <div className="table-wrap">
                <table className="data-table ss-table">
                  <thead><tr><th>Product</th><th>Sold</th><th>Free</th><th>Total</th><th>Amount</th><th>Shops</th></tr></thead>
                  <tbody>
                    {d.products.map((p) => (
                      <tr key={p.variantId}>
                        <td><b>{p.product}</b> <span className="muted">· {p.label}</span></td>
                        <td>{p.soldQty}</td>
                        <td>{p.freeQty || '—'}</td>
                        <td><b>{p.totalQty}</b></td>
                        <td>{money(p.amountCents)}</td>
                        <td>{p.shops}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr><td>Total</td><td>{d.totals.soldUnits}</td><td>{d.totals.freeUnits}</td><td>{d.totals.units}</td><td>{money(d.products.reduce((a, p) => a + p.amountCents, 0))}</td><td /></tr>
                  </tfoot>
                </table>
              </div>
            </section>
          )}

          {!!d.shops.length && (
            <section className="panel">
              <div className="panel-head"><h3>Shops · කඩ (කාටද ගියේ)</h3></div>
              <div className="ss-shops">
                {d.shops.map((s) => {
                  const open = openShop === s.customerId;
                  return (
                    <div key={s.customerId} className={`ss-shop ${open ? 'open' : ''}`}>
                      <button type="button" className="ss-shop-head" onClick={() => setOpenShop(open ? null : s.customerId)} aria-expanded={open}>
                        <span><b>{s.shopName}</b><small>{s.invoices.length} bill(s) · {s.items.reduce((a, i) => a + i.soldQty + i.freeQty, 0)} units</small></span>
                        <span className="ss-shop-amt"><b>{money(s.totalCents)}</b>{s.totalCents > s.paidCents && <small className="ss-due">due {money(s.totalCents - s.paidCents)}</small>}</span>
                        <ChevronDown size={16} className="ss-chev" />
                      </button>
                      {open && (
                        <div className="ss-shop-body">
                          <ul className="ss-items">
                            {s.items.map((i, n) => (
                              <li key={n}>
                                <span>{i.product} <span className="muted">· {i.label}</span></span>
                                <span>{i.soldQty}{i.freeQty ? <em> + {i.freeQty} free</em> : null}</span>
                                <span>{money(i.amountCents)}</span>
                              </li>
                            ))}
                          </ul>
                          <div className="ss-bills">
                            {s.invoices.map((b) => (
                              <span key={b.id}>{single ? hm(b.at) : dm(b.at)} · {b.number} · {money(b.totalCents)}{b.paidCents < b.totalCents ? ` (paid ${money(b.paidCents)})` : ' ✓'}{admin && b.rep ? ` · ${b.rep}` : ''}</span>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {admin && d.reps.length > 0 && !rep && (
            <section className="panel">
              <div className="panel-head"><h3>Sales reps · නියෝජිතයින්</h3></div>
              <div className="table-wrap">
                <table className="data-table ss-table">
                  <thead><tr><th>Rep</th><th>Bills</th><th>Shops</th><th>Sales</th><th>Paid</th></tr></thead>
                  <tbody>
                    {d.reps.map((r) => (
                      <tr key={r.repId}><td><b>{r.name}</b></td><td>{r.invoices}</td><td>{r.shops}</td><td>{money(r.totalCents)}</td><td>{money(r.paidCents)}</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {!!d.payments.length && (
            <section className="panel">
              <button type="button" className="ss-toggle" onClick={() => setShowPayments(!showPayments)} aria-expanded={showPayments}>
                <h3>Payments received · ලැබුණු ගෙවීම් ({d.payments.length})</h3>
                <ChevronDown size={16} className="ss-chev" />
              </button>
              {showPayments && (
                <div className="table-wrap">
                  <table className="data-table ss-table">
                    <thead><tr><th>Time</th><th>Shop</th><th>Bill</th><th>Method</th><th>Amount</th></tr></thead>
                    <tbody>
                      {d.payments.map((x) => (
                        <tr key={x.id}><td>{single ? hm(x.created_at) : dm(x.created_at)}</td><td>{x.shop_name}</td><td>{x.number}</td><td>{x.method}</td><td>{money(x.amount_cents)}</td></tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}

type StockRow = { variantId: string; product: string; sku: string; label: string; multiplier: number; lowStock: number; current: number; opening: number; received: number; transferIn: number; transferOut: number; sold: number; billedQty: number; free: number; returns: number; adjustOut: number; consignment: number; closing: number };
type StockSummary = { from: string; to: string; warehouses: Array<{ id: string; name: string }>; rows: StockRow[] };

function StockBalance({ q }: { q: { data?: StockSummary; isLoading: boolean; error: unknown } }) {
  if (q.isLoading) return <div className="panel muted">Loading… · පූරණය වෙමින්…</div>;
  if (q.error) return <div className="error">{(q.error as Error).message}</div>;
  const d = q.data;
  if (!d) return null;
  const sum = (k: keyof StockRow) => d.rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
  return (
    <section className="panel">
      <h3>Stock balance · තොග ශේෂය</h3>
      <p className="muted small">Counted in stock units (packets). Items marked ×10 use 10 stock units per sale. Locations: {d.warehouses.map((w) => w.name).join(', ') || '—'}</p>
      <div className="table-scroll">
        <table className="data-table ss-table">
          <thead>
            <tr><th>Product</th><th>Opening</th><th>Received</th><th>Transfer in</th><th>Transfer out</th><th>Sold</th><th>Free</th><th>Returns</th><th>Adjust / other out</th><th>Closing</th><th>Now</th></tr>
          </thead>
          <tbody>
            {d.rows.map((r) => (
              <tr key={r.variantId} className={r.closing <= r.lowStock ? 'warn-row' : ''}>
                <td><b>{r.product}</b><br /><span className="muted small">{r.sku} · {r.label}{r.multiplier > 1 ? ` · ×${r.multiplier}` : ''}</span></td>
                <td>{r.opening}</td><td>{r.received || ''}</td><td>{r.transferIn || ''}</td><td>{r.transferOut || ''}</td>
                <td>{r.sold || ''}</td><td>{r.free || ''}</td><td>{r.returns || ''}</td><td>{r.adjustOut + r.consignment || ''}</td>
                <td><b>{r.closing}</b></td><td>{r.current}</td>
              </tr>
            ))}
            {!d.rows.length && <tr><td colSpan={11} className="muted">No stock movement in this period.</td></tr>}
          </tbody>
          {!!d.rows.length && (
            <tfoot>
              <tr><th>Total</th><th>{sum('opening')}</th><th>{sum('received')}</th><th>{sum('transferIn')}</th><th>{sum('transferOut')}</th><th>{sum('sold')}</th><th>{sum('free')}</th><th>{sum('returns')}</th><th>{sum('adjustOut') + sum('consignment')}</th><th>{sum('closing')}</th><th>{sum('current')}</th></tr>
            </tfoot>
          )}
        </table>
      </div>
    </section>
  );
}

type RouteRow = { areaId: string; name: string; shops: number; specialShops: number; invoices: number; buyingShops: number; salesCents: number; creditCents: number; discountCents: number; collectedCents: number; outstandingCents: number; overdueCents: number };

function RouteReport({ q }: { q: { data?: { rows: RouteRow[] }; isLoading: boolean; error: unknown } }) {
  if (q.isLoading) return <div className="panel muted">Loading… · පූරණය වෙමින්…</div>;
  if (q.error) return <div className="error">{(q.error as Error).message}</div>;
  const rows = q.data?.rows || [];
  const t = (k: keyof RouteRow) => rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
  return (
    <section className="panel">
      <h3>Route-wise report · ප්‍රදේශ අනුව වාර්තාව</h3>
      <p className="muted small">Sales, credit and collections use the route saved on each bill. Shops and outstanding use each shop&apos;s current route.</p>
      <div className="table-scroll">
        <table className="data-table ss-table">
          <thead><tr><th>Route</th><th>Shops</th><th>Bills</th><th>Sales</th><th>Discount</th><th>Credit given</th><th>Collected</th><th>Outstanding</th><th>Overdue</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.areaId || 'none'}>
                <td><span className="area-badge">📍 {r.name}</span></td>
                <td>{r.shops}{r.specialShops ? <small className="muted"> · ★{r.specialShops}</small> : null}</td>
                <td>{r.invoices}{r.buyingShops ? <small className="muted"> · {r.buyingShops} shops</small> : null}</td>
                <td><b className="hl-total">{money(r.salesCents)}</b></td>
                <td>{r.discountCents ? <span className="hl-chip hl-discount">{money(r.discountCents)}</span> : '—'}</td>
                <td>{r.creditCents ? <span className="hl-chip hl-credit">{money(r.creditCents)}</span> : '—'}</td>
                <td>{r.collectedCents ? <span className="hl-chip hl-paid">{money(r.collectedCents)}</span> : '—'}</td>
                <td>{r.outstandingCents ? <span className="hl-chip hl-credit">{money(r.outstandingCents)}</span> : '—'}</td>
                <td>{r.overdueCents ? <b style={{ color: '#c0392b' }}>{money(r.overdueCents)}</b> : '—'}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={9} className="muted">No routes yet.</td></tr>}
          </tbody>
          {!!rows.length && (
            <tfoot><tr><th>Total</th><th>{t('shops')}</th><th>{t('invoices')}</th><th>{money(t('salesCents'))}</th><th>{money(t('discountCents'))}</th><th>{money(t('creditCents'))}</th><th>{money(t('collectedCents'))}</th><th>{money(t('outstandingCents'))}</th><th>{money(t('overdueCents'))}</th></tr></tfoot>
          )}
        </table>
      </div>
    </section>
  );
}
