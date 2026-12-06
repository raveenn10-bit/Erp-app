"use client";
// Admin-only record management: delete (void) / edit invoices, edit / delete
// products, edit / clear stock lines. All checks are repeated on the server.
import { AreaPicker } from "./area-picker";
import { useState } from "react";
import { createPortal } from "react-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Pencil, Trash2, X } from "lucide-react";
import { api } from "@/lib/api";
import { toast } from "@/lib/native";
import { productImage } from "@/components/pos";

/** Two-step inline confirm: first tap arms, second tap runs. No browser dialogs. */
export function ConfirmButton({
  label,
  confirmLabel = "Confirm",
  onConfirm,
  danger = true,
  disabled,
  small,
}: {
  label: React.ReactNode;
  confirmLabel?: string;
  onConfirm: () => Promise<void> | void;
  danger?: boolean;
  disabled?: boolean;
  small?: boolean;
}) {
  const [armed, setArmed] = useState(false),
    [busy, setBusy] = useState(false);
  const cls = `${danger ? "danger" : "secondary"}${small ? " small" : ""}`;
  if (!armed)
    return (
      <button type="button" className={cls} disabled={disabled} onClick={() => setArmed(true)}>
        {label}
      </button>
    );
  return (
    <span className="confirm-pair">
      <button
        type="button"
        className={`danger${small ? " small" : ""}`}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await onConfirm();
          } finally {
            setBusy(false);
            setArmed(false);
          }
        }}
      >
        <Check size={14} />
        {busy ? "…" : confirmLabel}
      </button>
      <button type="button" className={`secondary${small ? " small" : ""}`} disabled={busy} onClick={() => setArmed(false)}>
        <X size={14} />
      </button>
    </span>
  );
}

/* ---------------------------------------------------------------- invoices */

export function InvoiceAdminBar({
  id,
  status,
  onEdit,
  onDone,
}: {
  id: string;
  status: string;
  onEdit: () => void;
  onDone: () => void;
}) {
  const client = useQueryClient();
  const [error, setError] = useState("");
  if (status !== "posted")
    return <div className="admin-bar muted">මෙම invoice එක delete (void) කර ඇත · This invoice was deleted (voided).</div>;
  return (
    <div className="admin-bar">
      <span className="muted">Admin:</span>
      <button type="button" className="secondary small" onClick={onEdit}>
        <Pencil size={14} />
        Edit · සංස්කරණය
      </button>
      <ConfirmButton
        small
        label={
          <>
            <Trash2 size={14} />
            Delete · මකන්න
          </>
        }
        confirmLabel="Delete invoice"
        onConfirm={async () => {
          setError("");
          try {
            await api(`/invoices/${id}/void`, { method: "POST", body: JSON.stringify({ reason: "Deleted by admin" }) });
            toast("Invoice deleted — stock returned, payments reversed.");
            await client.invalidateQueries();
            onDone();
          } catch (e) {
            setError((e as Error).message);
          }
        }}
      />
      {error && <div className="error" style={{ flexBasis: "100%" }}>{error}</div>}
      <div className="muted" style={{ flexBasis: "100%", fontSize: 12 }}>
        Delete කළාම stock එක ආපහු එකතු වෙනවා, ගෙවීම් reverse වෙනවා. Edit එකෙන් පරණ invoice එක void වෙලා අලුත් එකක් හැදෙනවා.
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- products */

type VariantEdit = {
  id: string;
  label: string;
  unit: string;
  grams: number | null;
  retail_cents: number;
  wholesale_cents: number;
  shop_price_cents: number;
  cost_cents: number;
  low_stock: number;
  stock_multiplier?: number;
  retail_set?: number;
  wholesale_set?: number;
};
type ProductEdit = { name: string; sku: string; barcode: string | null; category_id?: string | null; brand?: string; product_type?: string; packaging?: string; image_url?: string | null };

/** Shrink a photo to ≤ 600 px WebP in the browser before upload (keeps D1 small). */
async function toWebp(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const k = Math.min(1, 600 / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    let q = 0.82, out = c.toDataURL("image/webp", q);
    if (!out.startsWith("data:image/webp")) out = c.toDataURL("image/jpeg", q);
    while (out.length > 520_000 && q > 0.4) { q -= 0.12; out = c.toDataURL(out.startsWith("data:image/webp") ? "image/webp" : "image/jpeg", q); }
    return out;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  if (typeof document === "undefined") return null;
  return createPortal(
    <div className="dialog-backdrop" data-overlay onMouseDown={onClose} style={{ zIndex: 1400 }}>
      <div className="dialog-card" role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.stopPropagation()} style={{ maxWidth: 720, width: "100%", maxHeight: "90vh", overflow: "auto" }}>
        <div className="panel-head">
          <h3>{title}</h3>
          <button type="button" className="secondary small" onClick={onClose}>
            <X size={14} />
            Close
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

const rs = (cents: number) => (cents / 100).toString();
const toCents = (v: string) => Math.max(0, Math.round((Number(v) || 0) * 100));

function ProductEditDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const client = useQueryClient();
  const q = useQuery({
    queryKey: ["product-edit", id],
    queryFn: () => api<{ product: ProductEdit; variants: VariantEdit[] }>(`/products/${id}`),
  });
  const cats = useQuery({ queryKey: ["categories"], queryFn: () => api<Array<{ id: string; name: string }>>("/categories") });
  const [imgBusy, setImgBusy] = useState(false);
  async function upload(file?: File | null) {
    if (!file) return;
    setImgBusy(true);
    try {
      await api(`/products/${id}/image`, { method: "PUT", body: JSON.stringify({ dataUrl: await toWebp(file) }) });
      toast("Photo saved");
      await client.invalidateQueries();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setImgBusy(false);
    }
  }
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [added, setAdded] = useState<string[]>([]),
    [removed, setRemoved] = useState<string[]>([]);
  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!q.data) return;
    const kept = q.data.variants.filter((v) => !removed.includes(v.id));
    const f = new FormData(e.currentTarget),
      g = (k: string) => String(f.get(k) ?? "");
    setBusy(true);
    setError("");
    try {
      await api(`/products/${id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: g("name"),
          categoryId: g("categoryId") || null,
          brand: g("brand"),
          productType: g("productType"),
          packaging: g("packaging"),
          sku: g("sku"),
          barcode: g("barcode") || null,
          removeVariantIds: removed,
          variants: [...kept.map((v) => v.id), ...added].map((vid) => ({
            id: added.includes(vid) ? undefined : vid,
            label: g(`${vid}.label`),
            unit: g(`${vid}.unit`),
            grams: Number(g(`${vid}.grams`)) > 0 ? Math.round(Number(g(`${vid}.grams`))) : null,
            wholesaleCents: toCents(g(`${vid}.wholesale`)),
            retailCents: toCents(g(`${vid}.retail`)),
            shopPriceCents: toCents(g(`${vid}.shop`)),
            costCents: toCents(g(`${vid}.cost`)),
            lowStock: Math.max(0, Math.round(Number(g(`${vid}.low`)) || 0)),
            stockMultiplier: Math.min(1000, Math.max(1, Math.round(Number(g(`${vid}.mult`)) || 1))),
            retailSet: f.get(`${vid}.retailSet`) === "on",
            wholesaleSet: f.get(`${vid}.wholesaleSet`) === "on",
          })),
        }),
      });
      toast("Product updated");
      await client.invalidateQueries();
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title="Edit product · Product සංස්කරණය" onClose={onClose}>
      {q.isLoading && <p className="muted">Loading…</p>}
      {q.isError && <div className="error">{(q.error as Error).message}</div>}
      {q.data && (
        <form onSubmit={save}>
          {error && <div className="error">{error}</div>}
          <div className="form-grid">
            <label>
              Product name
              <input name="name" required defaultValue={q.data.product.name} />
            </label>
            <label>
              SKU
              <input name="sku" required defaultValue={q.data.product.sku} />
            </label>
            <label>
              Barcode
              <input name="barcode" defaultValue={q.data.product.barcode || ""} />
            </label>
            <label>
              Category
              <select name="categoryId" defaultValue={q.data.product.category_id || ""}>
                <option value="">— None —</option>
                {(cats.data || []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </label>
            <label>
              Brand
              <input name="brand" defaultValue={q.data.product.brand || ""} placeholder="Nugathalawa" />
            </label>
            <label>
              Product type
              <input name="productType" defaultValue={q.data.product.product_type || ""} placeholder="Tea bags / BOPF / Milk tea…" />
            </label>
            <label>
              Packaging
              <input name="packaging" defaultValue={q.data.product.packaging || ""} placeholder="pouch / bag / bottle / bucket / carton" />
            </label>
          </div>
          <div className="prod-photo">
            {q.data.product.image_url ? <img src={productImage(q.data.product.image_url)} alt="" /> : <span className="muted">No photo</span>}
            <label className="secondary small prod-photo-btn">
              {imgBusy ? "Uploading…" : q.data.product.image_url ? "Replace photo" : "Upload photo"}
              <input type="file" accept="image/*" hidden disabled={imgBusy} onChange={(e) => upload(e.target.files?.[0])} />
            </label>
            {q.data.product.image_url && (
              <button type="button" className="secondary small" disabled={imgBusy} onClick={async () => { await api(`/products/${id}/image`, { method: "DELETE" }); await client.invalidateQueries(); }}>
                Remove photo
              </button>
            )}
          </div>
          {[...q.data.variants.filter((v) => !removed.includes(v.id)), ...added.map((id) => ({ id, label: "", unit: "pack", grams: null, retail_cents: 0, wholesale_cents: 0, shop_price_cents: 0, cost_cents: 0, low_stock: 0, stock_multiplier: 1, retail_set: 1, wholesale_set: 1, isNew: true }))].map((v) => (
            <fieldset key={v.id} className="variant-edit">
              <legend>
                {"isNew" in v ? "New pack size · අලුත්" : v.label}{" "}
                <button
                  type="button"
                  className="secondary small"
                  onClick={() => ("isNew" in v ? setAdded((a) => a.filter((x) => x !== v.id)) : setRemoved((r) => [...r, v.id]))}
                >
                  <Trash2 size={12} /> Remove
                </button>
              </legend>
              <div className="form-grid">
                <label>
                  Variant / pack
                  <input name={`${v.id}.label`} required defaultValue={v.label} />
                </label>
                <label>
                  Unit
                  <input name={`${v.id}.unit`} required defaultValue={v.unit} />
                </label>
                <label>
                  Grams
                  <input name={`${v.id}.grams`} type="number" min="0" defaultValue={v.grams ?? ""} />
                </label>
                <label>
                  Wholesale (Rs.)
                  <input name={`${v.id}.wholesale`} type="number" min="0" step="0.01" required defaultValue={rs(v.wholesale_cents)} />
                </label>
                <label>
                  Retail (Rs.)
                  <input name={`${v.id}.retail`} type="number" min="0" step="0.01" required defaultValue={rs(v.retail_cents)} />
                </label>
                <label>
                  Shop selling (Rs.)
                  <input name={`${v.id}.shop`} type="number" min="0" step="0.01" defaultValue={rs(v.shop_price_cents)} />
                </label>
                <label>
                  Cost (Rs.)
                  <input name={`${v.id}.cost`} type="number" min="0" step="0.01" required defaultValue={rs(v.cost_cents)} />
                </label>
                <label>
                  Low stock alert
                  <input name={`${v.id}.low`} type="number" min="0" defaultValue={v.low_stock} />
                </label>
                <label>
                  Stock per billed unit (catering = 10)
                  <input name={`${v.id}.mult`} type="number" min="1" max="1000" defaultValue={v.stock_multiplier || 1} />
                </label>
                <label className="check-field">
                  <input type="checkbox" name={`${v.id}.retailSet`} defaultChecked={v.retail_set !== 0} /> Retail price is set
                </label>
                <label className="check-field">
                  <input type="checkbox" name={`${v.id}.wholesaleSet`} defaultChecked={v.wholesale_set !== 0} /> Wholesale price is set
                </label>
              </div>
            </fieldset>
          ))}
          <div className="form-actions" style={{ justifyContent: "flex-start" }}>
            <button type="button" className="secondary small" onClick={() => setAdded((a) => [...a, `new-${Date.now()}`])}>
              + Add pack size · ප්‍රමාණයක් එකතු කරන්න
            </button>
            {!!removed.length && <span className="muted" style={{ fontSize: 12 }}>{removed.length} pack size(s) will be removed on save (only if never sold).</span>}
          </div>
          <p className="muted" style={{ fontSize: 12 }}>
            මිල වෙනස් කළාම අලුත් invoices වලට විතරයි බලපාන්නේ. පරණ invoices වෙනස් වෙන්නේ නැහැ.
          </p>
          <div className="form-actions">
            <button className="primary" disabled={busy}>
              {busy ? "Saving…" : "Save product"}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

export function ProductAdminActions({ productId, name }: { productId: string; name: string }) {
  const client = useQueryClient();
  const [editing, setEditing] = useState(false);
  return (
    <span className="row-actions">
      <button type="button" className="secondary small" aria-label={`Edit ${name}`} onClick={() => setEditing(true)}>
        <Pencil size={14} />
        Edit
      </button>
      <ConfirmButton
        small
        label={<Trash2 size={14} aria-label={`Delete ${name}`} />}
        confirmLabel="Delete"
        onConfirm={async () => {
          try {
            const r = await api<{ mode: "deleted" | "archived" }>(`/products/${productId}`, { method: "DELETE" });
            toast(
              r.mode === "deleted"
                ? `${name} deleted`
                : `${name} removed from the list (kept in old invoices as history)`,
            );
            await client.invalidateQueries();
          } catch (e) {
            toast((e as Error).message);
          }
        }}
      />
      {editing && <ProductEditDialog id={productId} onClose={() => setEditing(false)} />}
    </span>
  );
}

/* ------------------------------------------------------------------- stock */

export function StockAdminActions({
  warehouseId,
  variantId,
  quantity,
}: {
  warehouseId: string;
  variantId: string;
  quantity: number;
}) {
  const client = useQueryClient();
  const [editing, setEditing] = useState(false),
    [value, setValue] = useState(String(quantity)),
    [busy, setBusy] = useState(false);
  async function set(q: number, remove = false) {
    setBusy(true);
    try {
      await api("/stock/set", { method: "POST", body: JSON.stringify({ warehouseId, variantId, quantity: q, remove: remove || undefined }) });
      toast(remove ? "Stock line deleted" : q === 0 ? "Stock cleared" : "Stock updated");
      setEditing(false);
      await client.invalidateQueries();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (editing)
    return (
      <span className="row-actions">
        <input
          type="number"
          min="0"
          inputMode="numeric"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          style={{ width: 80 }}
          aria-label="New quantity"
        />
        <button
          type="button"
          className="primary small"
          disabled={busy || value === "" || Number(value) < 0}
          onClick={() => set(Math.round(Number(value)))}
        >
          <Check size={14} />
        </button>
        <button type="button" className="secondary small" onClick={() => setEditing(false)}>
          <X size={14} />
        </button>
      </span>
    );
  return (
    <span className="row-actions">
      <button
        type="button"
        className="secondary small"
        onClick={() => {
          setValue(String(quantity));
          setEditing(true);
        }}
      >
        <Pencil size={14} />
        Edit
      </button>
      <ConfirmButton
        small
        label={<Trash2 size={14} aria-label="Delete stock line" />}
        confirmLabel="Delete"
        onConfirm={() => set(0, true)}
      />
    </span>
  );
}

/* --------------------------------------------------------------- customers */

type CustomerRow = {
  id: string; shop_name: string; owner_name: string; phone?: string; whatsapp?: string; address?: string; location?: string;
  type: string; credit_days: number; credit_limit_cents: number; area_id?: string | null;
};

function CustomerEditDialog({ c, reps, onClose }: { c: CustomerRow; reps: Array<{ id: string; name: string }>; onClose: () => void }) {
  const client = useQueryClient();
  const assigned = useQuery({ queryKey: ["customer-reps", c.id], queryFn: () => api<string[]>(`/customers/${c.id}/reps`) });
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget),
      g = (k: string) => String(f.get(k) ?? "").trim();
    setBusy(true);
    setError("");
    try {
      await api(`/customers/${c.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          shopName: g("shopName"), ownerName: g("ownerName"), phone: g("phone"), whatsapp: g("whatsapp"),
          address: g("address"), location: g("location"), type: g("type"),
          creditLimitCents: toCents(g("creditLimit")), creditDays: Math.min(45, Math.max(0, Math.round(Number(g("creditDays")) || 0))),
          areaId: g("areaId") || null,
        }),
      });
      await api(`/customers/${c.id}/reps`, { method: "PUT", body: JSON.stringify({ repIds: f.getAll("reps").map(String) }) });
      toast("Customer updated");
      await client.invalidateQueries();
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog title="Edit shop · කඩය සංස්කරණය" onClose={onClose}>
      <form onSubmit={save}>
        {error && <div className="error">{error}</div>}
        <div className="form-grid">
          <label>Shop name<input name="shopName" required defaultValue={c.shop_name} /></label>
          <label>Owner name<input name="ownerName" required defaultValue={c.owner_name} /></label>
          <label>Phone<input name="phone" defaultValue={c.phone || ""} /></label>
          <label>WhatsApp<input name="whatsapp" defaultValue={c.whatsapp || ""} /></label>
          <label>Address<input name="address" defaultValue={c.address || ""} /></label>
          <label>Area / location<input name="location" defaultValue={c.location || ""} /></label>
          <AreaPicker defaultValue={c.area_id} />
          <label>Type<select name="type" defaultValue={c.type}><option value="wholesale">Wholesale</option><option value="retail">Retail</option></select></label>
          <label>Credit limit (Rs.)<input name="creditLimit" type="number" min="0" step="0.01" defaultValue={rs(c.credit_limit_cents || 0)} /></label>
          <label>Credit days (0–45)<input name="creditDays" type="number" min="0" max="45" defaultValue={c.credit_days || 0} /></label>
        </div>
        <fieldset className="variant-edit">
          <legend>Assigned sales reps · පවරා ඇති නියෝජිතයින්</legend>
          {assigned.isLoading ? <p className="muted">Loading…</p> : (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
              {reps.map((r) => (
                <label key={r.id} className="check-field" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                  <input type="checkbox" name="reps" value={r.id} defaultChecked={assigned.data?.includes(r.id)} />
                  {r.name}
                </label>
              ))}
              {!reps.length && <span className="muted">No sales reps yet (Team).</span>}
            </div>
          )}
        </fieldset>
        <div className="form-actions">
          <button className="primary" disabled={busy || assigned.isLoading}>{busy ? "Saving…" : "Save shop"}</button>
        </div>
      </form>
    </Dialog>
  );
}

export function CustomerAdminActions({ c, reps }: { c: CustomerRow; reps: Array<{ id: string; name: string }> }) {
  const client = useQueryClient();
  const [editing, setEditing] = useState(false);
  return (
    <span className="row-actions" onClick={(e) => e.stopPropagation()}>
      <button type="button" className="secondary small" onClick={() => setEditing(true)}>
        <Pencil size={14} />
        Edit
      </button>
      <ConfirmButton
        small
        label={<Trash2 size={14} aria-label={`Delete ${c.shop_name}`} />}
        confirmLabel="Delete"
        onConfirm={async () => {
          try {
            const r = await api<{ mode: "deleted" | "archived" }>(`/customers/${c.id}`, { method: "DELETE" });
            toast(r.mode === "deleted" ? `${c.shop_name} deleted` : `${c.shop_name} removed from the list (kept in old bills as history)`);
            await client.invalidateQueries();
          } catch (e) {
            toast((e as Error).message);
          }
        }}
      />
      {editing && <CustomerEditDialog c={c} reps={reps} onClose={() => setEditing(false)} />}
    </span>
  );
}

/** Admin: reverse a wrongly recorded payment (kept in payment_reversals; invoice balance goes back up). */
export function PaymentDeleteButton({ id }: { id: string }) {
  const client = useQueryClient();
  return (
    <ConfirmButton
      small
      label={<Trash2 size={13} aria-label="Reverse payment" />}
      confirmLabel="Reverse"
      onConfirm={async () => {
        const reason = typeof window !== "undefined" ? window.prompt("Reason for reversing this payment? · හේතුව", "Wrong entry") : "Wrong entry";
        if (reason === null) return;
        try {
          await api(`/payments/${id}`, { method: "DELETE", body: JSON.stringify({ reason: reason || "Wrong entry" }) });
          toast("Payment reversed — kept in history, invoice balance updated");
          await client.invalidateQueries();
        } catch (e) {
          toast((e as Error).message);
        }
      }}
    />
  );
}

/** Admin: delete a vehicle (unused → removed; with history → set Inactive). */
export function VehicleDeleteButton({ id, name }: { id: string; name: string }) {
  const client = useQueryClient();
  return (
    <ConfirmButton
      small
      label={<Trash2 size={13} aria-label={`Delete ${name}`} />}
      confirmLabel="Delete"
      onConfirm={async () => {
        try {
          const r = await api<{ mode: string }>(`/vehicles/${id}`, { method: "DELETE" });
          toast(r.mode === "deleted" ? `${name} deleted` : `${name} set Inactive (has route history)`);
          await client.invalidateQueries();
        } catch (e) {
          toast((e as Error).message);
        }
      }}
    />
  );
}
