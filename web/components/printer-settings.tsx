'use client';
import { useEffect, useMemo, useState } from 'react';
import { Bluetooth, Minus, Plus, Printer, ReceiptText, RefreshCw, Save, Share2 } from 'lucide-react';
import { InvoiceReceipt } from '@/components/invoice-document';
import { isNative, type PrinterDevice } from '@/lib/native';
import {
  DEFAULT_PRINTER, LAYOUT_DEFAULTS, listPairedPrinters, loadPrinter, paperSpec, printReceipt, sanitizeLayout, saveLayoutForAll,
  savePrinter, testReceiptModel, type PrinterSettings,
} from '@/lib/invoice/printer';

type Preset = '58' | '80' | 'custom';

/**
 * Number box that lets you type freely (e.g. "1" on the way to "12") and only
 * checks the range when you finish (leave the box / press Done), plus − / + buttons.
 */
function NumField({ label, value, min, max, step = 1, onCommit }: { label: string; value: number; min: number; max: number; step?: number; onCommit: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => { setText(String(value)); }, [value]);
  const commit = (raw: string) => {
    const n = Number(raw.replace(',', '.'));
    const v = Number.isFinite(n) && raw.trim() !== '' ? Math.min(max, Math.max(min, Math.round(n / step) * step)) : value;
    setText(String(v)); if (v !== value) onCommit(v);
  };
  const bump = (d: number) => commit(String(Math.round((value + d) * 100) / 100));
  return (
    <label className="num-field">{label}
      <span className="num-row">
        <button type="button" className="secondary" aria-label={`Decrease ${label}`} onClick={() => bump(-step)} disabled={value <= min}><Minus size={16} /></button>
        <input type="text" inputMode={step < 1 ? 'decimal' : 'numeric'} value={text} onChange={e => setText(e.target.value.replace(/[^0-9.,]/g, ''))}
          onBlur={e => commit(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} aria-label={label} />
        <button type="button" className="secondary" aria-label={`Increase ${label}`} onClick={() => bump(step)} disabled={value >= max}><Plus size={16} /></button>
      </span>
      <small>{min}–{max}</small>
    </label>
  );
}
const presetOf = (s: PrinterSettings): Preset => (s.paperWidthMm === 58 ? '58' : s.paperWidthMm === 80 ? '80' : 'custom');

/**
 * Thermal bill printer settings: printer connection (this phone) + receipt layout
 * (paper width, printable width, font size, margin, copies, logo) with live preview
 * and test print. Admin can save the layout as the default for every device.
 */
export function PrinterSettingsPanel({ admin = false, businessName = '', onChange, embedded = false }: {
  admin?: boolean; businessName?: string; onChange?: (s: PrinterSettings) => void; embedded?: boolean;
}) {
  const [s, setS] = useState<PrinterSettings>(DEFAULT_PRINTER);
  const [devices, setDevices] = useState<PrinterDevice[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ t: string; ok: boolean } | null>(null);
  const native = isNative();
  useEffect(() => { loadPrinter().then(v => { setS(v); onChange?.(v); }); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Every change is kept on this phone straight away.
  function update(patch: Partial<PrinterSettings>) {
    setS(cur => {
      const next = { ...cur, ...patch };
      const out = { ...next, ...sanitizeLayout(next) };
      savePrinter(out); onChange?.(out);
      return out;
    });
  }
  function choose(p: Preset) {
    if (p === '58') update({ paperWidthMm: 58, printableWidthMm: 48 });
    else if (p === '80') update({ paperWidthMm: 80, printableWidthMm: 72 });
    else update({ paperWidthMm: s.paperWidthMm === 58 || s.paperWidthMm === 80 ? 76 : s.paperWidthMm, printableWidthMm: s.paperWidthMm === 58 || s.paperWidthMm === 80 ? 68 : s.printableWidthMm });
  }
  async function run(label: string, fn: () => Promise<string | void>) {
    setBusy(label); setMsg(null);
    try { const r = await fn(); if (r) setMsg({ t: r, ok: true }); }
    catch (e) { setMsg({ t: (e as Error).message, ok: false }); }
    finally { setBusy(null); }
  }
  const spec = paperSpec(s);
  const sample = useMemo(() => testReceiptModel(businessName || 'Nugathalawa Ceylon Tea Export (Pvt) Ltd'), [businessName]);
  const preset = presetOf(s);
  // Preview scaled from printer dots to screen (~2.2 px per mm looks right on phones).
  const previewScale = Math.min(1, 240 / spec.dots);

  return (
    <section className={`panel prn ${embedded ? 'embedded' : ''}`} aria-label="Thermal bill printer settings">
      <div className="panel-head"><h3><ReceiptText size={18} /> Thermal bill printer · <span lang="si">රිසිට් මුද්‍රණය</span></h3></div>
      <div className="prn-grid">
        <div className="prn-form">
          <fieldset>
            <legend>Printer · <span lang="si">මුද්‍රණ ක්‍රමය</span> <small>(this phone)</small></legend>
            <div className="seg-row">
              {(['rawbt', 'bluetooth', 'system'] as const).map(mode => (
                <button key={mode} type="button" className={s.mode === mode ? 'primary' : 'secondary'} aria-pressed={s.mode === mode} onClick={() => update({ mode })} disabled={mode !== 'system' && !native}>
                  {mode === 'rawbt' ? 'RawBT app (recommended)' : mode === 'bluetooth' ? 'Bluetooth (direct)' : 'Android / browser print'}
                </button>
              ))}
            </div>
            {s.mode === 'rawbt' && <p className="muted">Pair the printer inside the RawBT app once. Each receipt is then sent portrait, at the exact width, and cut at the end.</p>}
            {s.mode === 'bluetooth' && (
              <>
                <p className="muted">Pair the printer in Android Settings → Bluetooth. <b>{s.device ? `Selected: ${s.device.name}` : 'No printer selected'}</b></p>
                <button type="button" className="secondary" disabled={!!busy} onClick={() => run('devices', async () => { setDevices(await listPairedPrinters()); })}>
                  <Bluetooth size={14} />{busy === 'devices' ? 'Loading…' : 'Find paired printers'}
                </button>
                {devices && (devices.length ? (
                  <ul className="device-list">{devices.map(d => (
                    <li key={d.address}><button type="button" className={s.device?.address === d.address ? 'primary' : 'secondary'} onClick={() => update({ device: d })}>{d.name}<small>{d.address}</small></button></li>
                  ))}</ul>
                ) : <p className="muted">No paired devices found.</p>)}
              </>
            )}
          </fieldset>

          <fieldset>
            <legend>Paper · <span lang="si">කඩදාසි</span></legend>
            <div className="seg-row" role="radiogroup" aria-label="Paper width">
              {(['58', '80', 'custom'] as const).map(p => (
                <button key={p} type="button" role="radio" aria-checked={preset === p} className={preset === p ? 'primary' : 'secondary'} onClick={() => choose(p)}>{p === 'custom' ? 'Custom' : `${p} mm`}</button>
              ))}
            </div>
            <div className="prn-fields">
              {preset === 'custom' && <NumField label="Paper width (mm)" value={s.paperWidthMm} min={40} max={120} onCommit={v => update({ paperWidthMm: v })} />}
              <NumField label="Printable width (mm)" value={s.printableWidthMm} min={30} max={s.paperWidthMm} onCommit={v => update({ printableWidthMm: v })} />
              <NumField label="Font size" value={s.fontSizePx} min={6} max={28} onCommit={v => update({ fontSizePx: v })} />
              <NumField label="Side margin (mm)" value={s.marginMm} min={0} max={10} step={0.5} onCommit={v => update({ marginMm: v })} />
              <NumField label="Copies" value={s.copies} min={1} max={5} onCommit={v => update({ copies: v })} />
              <label className="check-field"><input type="checkbox" checked={s.showLogo} onChange={e => update({ showLogo: e.target.checked })} /> Print logo</label>
            </div>
            <p className="muted">58 mm paper → printable 48 mm (384 dots). 80 mm → 72 mm (576 dots). If text is cut at the edges, lower the printable width or add margin.</p>
          </fieldset>

          <fieldset>
            <legend>Bill spacing · <span lang="si">බිල්පතේ ඉඩ</span> <small>(live preview)</small></legend>
            <p className="muted">Each section can be moved down separately. Values are millimetres on the printed paper.</p>
            <div className="prn-fields prn-spacing-fields">
              <NumField label="After address" value={s.headerGapMm} min={0} max={40} step={0.5} onCommit={v => update({ headerGapMm: v })} />
              <NumField label="Receipt details" value={s.receiptInfoGapMm} min={0} max={20} step={0.5} onCommit={v => update({ receiptInfoGapMm: v })} />
              <NumField label="Before customer" value={s.customerGapMm} min={0} max={30} step={0.5} onCommit={v => update({ customerGapMm: v })} />
              <NumField label="Before items" value={s.itemsGapMm} min={0} max={30} step={0.5} onCommit={v => update({ itemsGapMm: v })} />
              <NumField label="Between item rows" value={s.itemRowGapMm} min={0} max={10} step={0.5} onCommit={v => update({ itemRowGapMm: v })} />
              <NumField label="Before summary" value={s.summaryGapMm} min={0} max={30} step={0.5} onCommit={v => update({ summaryGapMm: v })} />
              <NumField label="Before subtotal / total" value={s.totalsGapMm} min={0} max={30} step={0.5} onCommit={v => update({ totalsGapMm: v })} />
              <NumField label="Before signatures" value={s.signatureGapMm} min={0} max={60} step={0.5} onCommit={v => update({ signatureGapMm: v })} />
              <NumField label="Bottom paper feed" value={s.bottomGapMm} min={0} max={60} step={0.5} onCommit={v => update({ bottomGapMm: v })} />
            </div>
            <button type="button" className="secondary prn-reset-spacing" onClick={() => update({
              headerGapMm: LAYOUT_DEFAULTS.headerGapMm, receiptInfoGapMm: LAYOUT_DEFAULTS.receiptInfoGapMm,
              customerGapMm: LAYOUT_DEFAULTS.customerGapMm, itemsGapMm: LAYOUT_DEFAULTS.itemsGapMm,
              itemRowGapMm: LAYOUT_DEFAULTS.itemRowGapMm, summaryGapMm: LAYOUT_DEFAULTS.summaryGapMm,
              totalsGapMm: LAYOUT_DEFAULTS.totalsGapMm, signatureGapMm: LAYOUT_DEFAULTS.signatureGapMm,
              bottomGapMm: LAYOUT_DEFAULTS.bottomGapMm,
            })}>Reset spacing</button>
          </fieldset>
        </div>

        <div className="prn-preview" aria-label="Receipt preview">
          <div className="prn-paper" style={{ width: Math.round(spec.dots * previewScale) + 16 }}>
            <div style={{ width: spec.dots, zoom: previewScale } as React.CSSProperties}>
              <InvoiceReceipt m={sample} spec={spec} />
            </div>
          </div>
          <small>{s.paperWidthMm} mm paper · {spec.dots} dots · preview</small>
        </div>
      </div>

      {msg && <p className={`ninv-msg ${msg.ok ? 'ok' : 'bad'}`} role="status">{msg.t}</p>}
      <div className="form-actions">
        <button type="button" className="primary" disabled={!!busy} onClick={() => run('test', () => printReceipt(testReceiptModel(businessName || 'PRINTER TEST'), s))}>
          <Printer size={16} />{busy === 'test' ? 'Printing…' : 'Test print'}
        </button>
        <button type="button" className="secondary" disabled={!!busy} onClick={() => run('save', async () => { await savePrinter(s); return 'Saved on this phone · මෙම දුරකථනයේ සුරැකිණි'; })}>
          <Save size={16} /> Save
        </button>
        {admin && (
          <button type="button" className="secondary" disabled={!!busy} onClick={() => run('all', async () => { await saveLayoutForAll(s); return 'Saved as the default for all phones and the web ERP.'; })}>
            <Share2 size={16} />{busy === 'all' ? 'Saving…' : 'Save for all devices'}
          </button>
        )}
        <button type="button" className="secondary icon-only" aria-label="Reload saved settings" onClick={() => loadPrinter().then(setS)}><RefreshCw size={16} /></button>
      </div>
    </section>
  );
}
