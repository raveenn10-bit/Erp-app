'use client';
// Special Customers: shops with their own pricing package, discount and credit settings.
import { Fragment, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Crown, Pencil, Plus, Save, ShieldCheck, Trash2, X } from 'lucide-react';
import { api, money } from '@/lib/api';
import { toast } from '@/lib/native';
import { describeTiers, effectiveRules, parseCustomerRules, type FreeIssueRule } from '@/lib/free-issue';

type Pack = { id: string; name: string; description: string; is_default: number; active: number; customers: number; prices: Array<{ variantId: string; priceCents: number }> };
type SC = {
  id: string; shop_name: string; owner_name: string; phone: string; address: string; credit_days: number; credit_limit_cents: number;
  special_discount_type: 'none' | 'percent' | 'fixed'; special_discount_value: number; allow_full_credit: number | null;
  special_free_issue_rules: string | FreeIssueRule[] | null;
  pricing_package_id: string | null; package_name: string | null; outstanding_cents: number; purchases_cents: number; last_purchase_at: string | null; next_due: string | null;
};
type Prod = { variant_id: string; name: string; label: string; wholesale_cents: number; retail_cents: number; wholesale_set?: number };
type Cust = { id: string; shop_name: string; owner_name?: string; is_special?: number };

const rs = (c: number) => (c / 100).toString();
const cents = (v: string) => Math.max(0, Math.round((Number(v) || 0) * 100));
const d = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString('en-GB', { timeZone: 'Asia/Colombo', day: '2-digit', month: 'short', year: 'numeric' }) : '—');

function SpecialEditor({ c, packs, products, globalRules, onClose }: { c: SC; packs: Pack[]; products: Prod[]; globalRules: FreeIssueRule[]; onClose: () => void }) {
  const client = useQueryClient();
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const savedRules = useMemo(() => parseCustomerRules(c.special_free_issue_rules), [c.special_free_issue_rules]);
  const [customFree, setCustomFree] = useState(savedRules !== null);
  const [freeRules, setFreeRules] = useState<FreeIssueRule[]>(() => savedRules ?? globalRules);
  const ruleFor = (variantId: string) => freeRules.find((r) => r.variantId === variantId)
    ?? globalRules.find((r) => r.variantId === variantId)
    ?? { variantId, active: false, tiers: [{ buy: 12, free: 1 }, { buy: 24, free: 3 }] };
  function updateRule(variantId: string, change: (r: FreeIssueRule) => FreeIssueRule) {
    setFreeRules((old) => {
      const base = ruleFor(variantId);
      const next = change({ ...base, tiers: base.tiers.map((t) => ({ ...t })) });
      return [...old.filter((r) => r.variantId !== variantId), next];
    });
  }
  async function save(e: React.FormEvent<HTMLFormElement>, remove = false) {
    e.preventDefault();
    const f = new FormData(e.currentTarget), g = (k: string) => String(f.get(k) ?? '');
    setBusy(true); setError('');
    try {
      const type = g('discountType') as SC['special_discount_type'];
      await api(`/customers/${c.id}/special`, {
        method: 'PUT',
        body: JSON.stringify(remove ? { isSpecial: false } : {
          isSpecial: true,
          packageId: g('packageId') || null,
          discountType: type,
          discountValue: type === 'percent' ? Math.round(Math.min(100, Number(g('discountValue')) || 0) * 100) : type === 'fixed' ? cents(g('discountValue')) : 0,
          creditDays: Math.min(45, Math.max(0, Math.round(Number(g('creditDays')) || 0))),
          creditLimitCents: cents(g('creditLimit')),
          allowFullCredit: g('fullCredit') === 'default' ? null : g('fullCredit') === 'yes',
          specialFreeIssueRules: customFree
            ? freeRules.filter((r) => r.active && r.tiers.some((t) => t.buy > 0 && t.free > 0)).map((r) => ({ ...r, tiers: r.tiers.filter((t) => t.buy > 0 && t.free > 0) }))
            : null,
        }),
      });
      toast(remove ? 'Removed from Special Customers' : 'Special customer saved');
      await client.invalidateQueries();
      onClose();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }
  return (
    <form className="panel sc-editor" onSubmit={(e) => save(e)}>
      <div className="panel-head"><h3><Crown size={16} /> {c.shop_name}</h3><button type="button" className="secondary small" onClick={onClose}><X size={14} /></button></div>
      {error && <div className="error">{error}</div>}
      <div className="form-grid">
        <label>Pricing package<select name="packageId" defaultValue={c.pricing_package_id || ''}><option value="">— Normal prices —</option>{packs.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label>Discount type<select name="discountType" defaultValue={c.special_discount_type}><option value="none">No discount</option><option value="percent">% of bill</option><option value="fixed">Rs per bill</option></select></label>
        <label>Discount value<input name="discountValue" type="number" min="0" step="0.01" defaultValue={c.special_discount_type === 'percent' ? c.special_discount_value / 100 : rs(c.special_discount_value)} /></label>
        <label>Credit period (days, 0–45)<input name="creditDays" type="number" min="0" max="45" defaultValue={c.credit_days} /></label>
        <label>Credit limit (Rs)<input name="creditLimit" type="number" min="0" step="0.01" defaultValue={rs(c.credit_limit_cents)} /></label>
        <label>Full credit (no cash now)<select name="fullCredit" defaultValue={c.allow_full_credit == null ? 'default' : c.allow_full_credit ? 'yes' : 'no'}><option value="default">Use credit policy</option><option value="yes">Allowed</option><option value="no">Not allowed</option></select></label>
      </div>
      <fieldset className="sc-free-rules">
        <legend><span>🎁 Special Customer Free Issue</span><small>මෙම customerට විතරක් වැඩිපුර free items දෙන්න</small></legend>
        <label className="check-field sc-free-switch">
          <input type="checkbox" checked={customFree} onChange={(e) => { setCustomFree(e.target.checked); if (e.target.checked && !freeRules.length) setFreeRules(globalRules); }} />
          Use custom Free Issue rules for this customer
        </label>
        {!customFree && <p className="muted">Global Free Issue settings will be used. Current: {globalRules.filter((r) => r.active).map((r) => describeTiers(r.tiers)).filter((v, i, a) => a.indexOf(v) === i).join(' · ') || 'No automatic offers'}</p>}
        {customFree && (
          <div className="table-wrap">
            <table className="data-table sc-free-table">
              <thead><tr><th>Product</th><th>Enable</th><th>Buy</th><th>Free</th><th>Buy</th><th>Free</th></tr></thead>
              <tbody>{products.map((p) => {
                const r = ruleFor(p.variant_id), tiers = [r.tiers[0] || { buy: 12, free: 1 }, r.tiers[1] || { buy: 24, free: 3 }];
                return <tr key={p.variant_id}>
                  <td><b>{p.name}</b><small>{p.label}</small></td>
                  <td><input type="checkbox" checked={r.active} aria-label={`Enable free issue ${p.name} ${p.label}`} onChange={(e) => updateRule(p.variant_id, (x) => ({ ...x, active: e.target.checked }))} /></td>
                  {tiers.map((t, i) => <Fragment key={i}>
                    <td><input type="number" min="1" value={t.buy} disabled={!r.active} aria-label={`Tier ${i + 1} buy quantity ${p.name}`} onChange={(e) => updateRule(p.variant_id, (x) => { const ts = [...tiers]; ts[i] = { ...ts[i], buy: Math.max(1, Math.floor(Number(e.target.value) || 1)) }; return { ...x, tiers: ts }; })} /></td>
                    <td><input type="number" min="1" value={t.free} disabled={!r.active} aria-label={`Tier ${i + 1} free quantity ${p.name}`} onChange={(e) => updateRule(p.variant_id, (x) => { const ts = [...tiers]; ts[i] = { ...ts[i], free: Math.max(1, Math.floor(Number(e.target.value) || 1)) }; return { ...x, tiers: ts }; })} /></td>
                  </Fragment>)}
                </tr>;
              })}</tbody>
            </table>
          </div>
        )}
      </fieldset>
      <div className="form-actions">
        <button type="button" className="secondary" disabled={busy} onClick={(e) => save({ preventDefault() {}, currentTarget: (e.currentTarget as HTMLButtonElement).form! } as unknown as React.FormEvent<HTMLFormElement>, true)}>Remove special</button>
        <button className="primary" disabled={busy}><Save size={15} /> {busy ? 'Saving…' : 'Save'}</button>
      </div>
    </form>
  );
}

function PackageEditor({ pack, products, onClose }: { pack: Pack | null; products: Prod[]; onClose: () => void }) {
  const client = useQueryClient();
  const initial = useMemo(() => new Map((pack?.prices || []).map((x) => [x.variantId, x.priceCents])), [pack]);
  const [prices, setPrices] = useState<Record<string, string>>(() => Object.fromEntries([...initial].map(([k, v]) => [k, rs(v)])));
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true); setError('');
    try {
      await api('/pricing-packages', {
        method: 'POST',
        body: JSON.stringify({
          id: pack?.id, name: String(f.get('name') || ''), description: String(f.get('description') || ''),
          isDefault: f.get('isDefault') === 'on', active: f.get('active') !== 'off',
          prices: Object.entries(prices).filter(([, v]) => v !== '' && Number(v) >= 0).map(([variantId, v]) => ({ variantId, priceCents: cents(v) })),
        }),
      });
      toast('Package saved');
      await client.invalidateQueries({ queryKey: ['pricing-packages'] });
      onClose();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }
  return (
    <form className="panel sc-editor" onSubmit={save}>
      <div className="panel-head"><h3>{pack ? 'Edit package' : 'New pricing package'}</h3><button type="button" className="secondary small" onClick={onClose}><X size={14} /></button></div>
      {error && <div className="error">{error}</div>}
      <div className="form-grid">
        <label>Package name<input name="name" required defaultValue={pack?.name || ''} placeholder="e.g. Hotel package" /></label>
        <label>Description<input name="description" defaultValue={pack?.description || ''} /></label>
        <label className="check-field"><input type="checkbox" name="isDefault" defaultChecked={!!pack?.is_default} /> Default for new special customers</label>
      </div>
      <p className="muted" style={{ fontSize: 12 }}>Leave a price empty to use the normal wholesale price for that product.</p>
      <div className="table-wrap">
        <table className="data-table">
          <thead><tr><th>Product</th><th>Wholesale</th><th>Special price (Rs)</th></tr></thead>
          <tbody>
            {products.map((p) => (
              <tr key={p.variant_id}>
                <td>{p.name} <span className="muted">· {p.label}</span></td>
                <td>{p.wholesale_set === 0 ? <em className="pos-noprice">Not set</em> : money(p.wholesale_cents)}</td>
                <td><input type="number" min="0" step="0.01" style={{ maxWidth: 130 }} value={prices[p.variant_id] ?? ''} placeholder="—" onChange={(e) => setPrices((x) => ({ ...x, [p.variant_id]: e.target.value }))} aria-label={`Special price ${p.name}`} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="form-actions"><button className="primary" disabled={busy}><Save size={15} /> {busy ? 'Saving…' : 'Save package'}</button></div>
    </form>
  );
}

function CreditPolicyCard() {
  const client = useQueryClient();
  const q = useQuery({ queryKey: ['credit-policy'], queryFn: () => api<{ allowFullCredit: boolean; minUpfrontType: 'none' | 'fixed' | 'percent'; minUpfrontValue: number; defaultCreditDays?: number }>('/credit-policy') });
  const [busy, setBusy] = useState(false);
  if (!q.data) return null;
  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget), type = String(f.get('type')) as 'none' | 'fixed' | 'percent';
    setBusy(true);
    try {
      await api('/credit-policy', { method: 'PUT', body: JSON.stringify({ allowFullCredit: f.get('full') === 'on', minUpfrontType: type, minUpfrontValue: type === 'fixed' ? cents(String(f.get('value'))) : Math.round(Number(f.get('value')) || 0), defaultCreditDays: Math.min(45, Math.max(0, Math.round(Number(f.get('days')) || 0))) }) });
      toast('Credit policy saved');
      await client.invalidateQueries({ queryKey: ['credit-policy'] });
    } catch (err) { toast((err as Error).message); } finally { setBusy(false); }
  }
  return (
    <form className="panel" onSubmit={save}>
      <div className="panel-head"><h3><ShieldCheck size={16} /> Credit policy · ණය ප්‍රතිපත්තිය</h3></div>
      <div className="form-grid">
        <label className="check-field"><input type="checkbox" name="full" defaultChecked={q.data.allowFullCredit} /> Allow full credit (no cash at billing)</label>
        <label>Minimum payment at billing<select name="type" defaultValue={q.data.minUpfrontType}><option value="none">None</option><option value="percent">% of bill</option><option value="fixed">Fixed Rs</option></select></label>
        <label>Default credit days (shops with no own credit days)<input name="days" type="number" min="0" max="45" defaultValue={q.data.defaultCreditDays ?? 30} /></label>
        <label>Minimum value (% or Rs)<input name="value" type="number" min="0" step="0.01" defaultValue={q.data.minUpfrontType === 'fixed' ? rs(q.data.minUpfrontValue) : q.data.minUpfrontValue} /></label>
      </div>
      <p className="muted" style={{ fontSize: 12 }}>Each shop's own credit days/limit still apply. A Special Customer can override full credit.</p>
      <div className="form-actions"><button className="primary" disabled={busy}><Save size={15} /> Save policy</button></div>
    </form>
  );
}

function DiscountPolicyCard() {
  const client = useQueryClient();
  const q = useQuery({ queryKey: ['discount-policy'], queryFn: () => api<{ repDiscountAllowed: boolean; repMaxPercent: number }>('/discount-policy') });
  const [busy, setBusy] = useState(false);
  if (!q.data) return null;
  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    try {
      await api('/discount-policy', { method: 'PUT', body: JSON.stringify({ repDiscountAllowed: f.get('allow') === 'on', repMaxPercent: Math.min(100, Math.max(0, Number(f.get('max')) || 0)) }) });
      toast('Discount rule saved');
      await client.invalidateQueries({ queryKey: ['discount-policy'] });
    } catch (err) { toast((err as Error).message); } finally { setBusy(false); }
  }
  return (
    <form className="panel" onSubmit={save}>
      <div className="panel-head"><h3><ShieldCheck size={16} /> Sales rep discount · නියෝජිත වට්ටම</h3></div>
      <div className="form-grid">
        <label className="check-field"><input type="checkbox" name="allow" defaultChecked={q.data.repDiscountAllowed} /> Sales reps may give a bill discount</label>
        <label>Maximum discount for reps (%)<input name="max" type="number" min="0" max="100" step="0.5" defaultValue={q.data.repMaxPercent} /></label>
      </div>
      <p className="muted" style={{ fontSize: 12 }}>Admin is never limited. A Special Customer's saved discount is always allowed. Free issues are not counted as discount.</p>
      <div className="form-actions"><button className="primary" disabled={busy}><Save size={15} /> Save rule</button></div>
    </form>
  );
}

export function SpecialCustomers({ admin, customers, products, onOpenAccount }: { admin: boolean; customers: Cust[]; products: Prod[]; onOpenAccount: (id: string) => void }) {
  const client = useQueryClient();
  const list = useQuery({ queryKey: ['special-customers'], queryFn: () => api<SC[]>('/special-customers') });
  const packs = useQuery({ queryKey: ['pricing-packages'], queryFn: () => api<Pack[]>('/pricing-packages') });
  const printSettings = useQuery({ queryKey: ['print-settings'], queryFn: () => api<{ freeIssueRules?: FreeIssueRule[] | null }>('/billing/print-settings') });
  const globalFreeRules = useMemo(() => effectiveRules(printSettings.data?.freeIssueRules, products), [printSettings.data, products]);
  const [view, setView] = useState<'customers' | 'packages' | 'policy'>('customers');
  const [editing, setEditing] = useState<SC | null>(null);
  const [editPack, setEditPack] = useState<Pack | null | 'new'>(null);
  const [convert, setConvert] = useState('');
  const candidates = customers.filter((c) => !c.is_special);
  async function makeSpecial() {
    if (!convert) return;
    try {
      await api(`/customers/${convert}/special`, { method: 'PUT', body: JSON.stringify({ isSpecial: true, packageId: packs.data?.find((p) => p.is_default && p.active)?.id ?? null }) });
      toast('Added to Special Customers');
      setConvert('');
      await client.invalidateQueries();
    } catch (e) { toast((e as Error).message); }
  }
  return (
    <div className="sc">
      <div className="ss-presets" role="tablist">
        <button type="button" className={view === 'customers' ? 'active' : ''} onClick={() => setView('customers')}><Crown size={13} /> Special customers</button>
        <button type="button" className={view === 'packages' ? 'active' : ''} onClick={() => setView('packages')}>Pricing packages</button>
        {admin && <button type="button" className={view === 'policy' ? 'active' : ''} onClick={() => setView('policy')}>Credit policy</button>}
      </div>

      {view === 'customers' && (
        <>
          <div className="panel sc-convert">
            <label>Make an existing shop special (no duplicate record) · පවතින කඩයක් Special කරන්න
              <select value={convert} onChange={(e) => setConvert(e.target.value)}>
                <option value="">Select shop</option>
                {candidates.map((c) => <option key={c.id} value={c.id}>{c.shop_name}{c.owner_name ? ` — ${c.owner_name}` : ''}</option>)}
              </select>
            </label>
            <button type="button" className="primary" disabled={!convert} onClick={makeSpecial}><Plus size={15} /> Add</button>
            <p className="muted" style={{ fontSize: 12, flexBasis: '100%', margin: 0 }}>New shops: add them in Customers, then make them special here. {admin ? '' : 'They get the default package until the admin assigns one.'}</p>
          </div>
          {editing && admin && <SpecialEditor c={editing} packs={packs.data || []} products={products} globalRules={globalFreeRules} onClose={() => setEditing(null)} />}
          <div className="sc-cards">
            {(list.data || []).map((c) => (
              <div key={c.id} className="panel sc-card">
                <div className="sc-card-head"><b><Crown size={14} /> {c.shop_name}</b>{admin && <button type="button" className="secondary small" onClick={() => setEditing(c)}><Pencil size={13} /> Edit</button>}</div>
                <span className="muted">{c.owner_name}{c.phone ? ` · ${c.phone}` : ''}</span>
                <div className="sc-tags">
                  <span className="pos-badge gold">{c.package_name || 'Normal prices'}</span>
                  {c.special_discount_type !== 'none' && <span className="sc-tag orange">{c.special_discount_type === 'percent' ? `${c.special_discount_value / 100}% off` : `${money(c.special_discount_value)} off`}</span>}
                  <span className="sc-tag">{c.credit_days ? `Credit ${c.credit_days} days` : 'Cash only'}</span>
                  {parseCustomerRules(c.special_free_issue_rules) !== null && <span className="sc-tag green">Custom free issue</span>}
                </div>
                <div className="sc-nums">
                  <span>Purchases<b>{money(c.purchases_cents)}</b></span>
                  <span className={c.outstanding_cents > 0 ? 'due' : ''}>Outstanding<b>{money(c.outstanding_cents)}</b></span>
                  <span>Last bill<b>{d(c.last_purchase_at)}</b></span>
                  {c.next_due && <span className={c.next_due < new Date().toISOString().slice(0, 10) ? 'due' : ''}>Next due<b>{d(c.next_due)}</b></span>}
                </div>
                <button type="button" className="secondary small" onClick={() => onOpenAccount(c.id)}>Purchase & payment history</button>
              </div>
            ))}
            {list.data && !list.data.length && <p className="muted">No special customers yet.</p>}
          </div>
        </>
      )}

      {view === 'packages' && (
        <>
          {admin && editPack === null && <button type="button" className="primary" onClick={() => setEditPack('new')}><Plus size={15} /> New package</button>}
          {admin && editPack !== null && <PackageEditor pack={editPack === 'new' ? null : editPack} products={products} onClose={() => setEditPack(null)} />}
          <div className="sc-cards">
            {(packs.data || []).map((p) => (
              <div key={p.id} className={`panel sc-card ${p.active ? '' : 'muted'}`}>
                <div className="sc-card-head"><b>{p.name}</b>{p.is_default ? <span className="pos-badge gold">Default</span> : null}</div>
                <span className="muted">{p.description || '—'}</span>
                <span>{p.prices.length} special prices · {p.customers} customers{p.active ? '' : ' · archived'}</span>
                {admin && (
                  <div className="row-actions">
                    <button type="button" className="secondary small" onClick={() => setEditPack(p)}><Pencil size={13} /> Edit</button>
                    <button type="button" className="secondary small" onClick={async () => { try { const r = await api<{ mode: string }>(`/pricing-packages/${p.id}`, { method: 'DELETE' }); toast(r.mode === 'deleted' ? 'Package deleted' : 'Package archived (customers still use it)'); await client.invalidateQueries({ queryKey: ['pricing-packages'] }); } catch (e) { toast((e as Error).message); } }}><Trash2 size={13} /></button>
                  </div>
                )}
              </div>
            ))}
            {packs.data && !packs.data.length && <p className="muted">No pricing packages yet.{admin ? ' Create one, then assign it to special customers.' : ''}</p>}
          </div>
        </>
      )}

      {view === 'policy' && admin && <><CreditPolicyCard /><DiscountPolicyCard /></>}
    </div>
  );
}
