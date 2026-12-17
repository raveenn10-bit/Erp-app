'use client';
// Customer route / area: picker used in the shop forms (with quick "add new route"),
// plus the admin list to rename or hide routes.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MapPin, Plus, Save } from 'lucide-react';
import { api } from '@/lib/api';
import { toast } from '@/lib/native';

export type Area = { id: string; name: string; active: number; customers: number };
export const useAreas = () => useQuery({ queryKey: ['areas'], queryFn: () => api<Area[]>('/areas'), staleTime: 60_000 });

/** Route select (posts as a hidden form field) with an inline "add new route" box. */
export function AreaPicker({ name = 'areaId', defaultValue = '', canCreate = true }: { name?: string; defaultValue?: string | null; canCreate?: boolean }) {
  const client = useQueryClient();
  const areas = useAreas();
  const [value, setValue] = useState(defaultValue || '');
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const list = (areas.data || []).filter((a) => a.active || a.id === value);
  async function add() {
    const n = draft.trim();
    if (n.length < 2) return toast('Enter a route name');
    setBusy(true);
    try {
      const r = await api<{ id: string; name: string }>('/areas', { method: 'POST', body: JSON.stringify({ name: n }) });
      await client.invalidateQueries({ queryKey: ['areas'] });
      setValue(r.id); setDraft(''); setAdding(false);
      toast(`Route "${r.name}" added`);
    } catch (e) {
      const m = (e as Error).message;
      const hit = (areas.data || []).find((a) => a.name.toLowerCase() === n.toLowerCase());
      if (hit) { setValue(hit.id); setAdding(false); setDraft(''); }
      toast(m);
    } finally { setBusy(false); }
  }
  return (
    <div className="area-picker">
      <span className="area-picker-label"><MapPin size={14} /> Route / Area · ප්‍රදේශය</span>
      <input type="hidden" name={name} value={value} />
      <div className="area-picker-row">
        {list.length > 24 ? (
          <select value={value} onChange={(e) => setValue(e.target.value)} aria-label="Route / area">
            <option value="">— No route —</option>
            {list.map((a) => <option key={a.id} value={a.id}>{a.name}{a.active ? '' : ' (hidden)'}</option>)}
          </select>
        ) : (
          // Simple: tap a route chip to pick it (tap again to clear).
          <div className="area-chips" role="radiogroup" aria-label="Route / area">
            {list.map((a) => (
              <button type="button" key={a.id} role="radio" aria-checked={value === a.id} className={value === a.id ? 'on' : ''} onClick={() => setValue(value === a.id ? '' : a.id)}>📍 {a.name}</button>
            ))}
            {!list.length && <span className="muted small">No routes yet — add one →</span>}
          </div>
        )}
        {canCreate && !adding && <button type="button" className="secondary" onClick={() => setAdding(true)}><Plus size={15} /> New route</button>}
      </div>
      {adding && (
        <div className="area-picker-row">
          <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="e.g. Galle, Matara, Kalutara" maxLength={60} autoFocus
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} aria-label="New route name" />
          <button type="button" className="primary" disabled={busy} onClick={add}><Plus size={15} /> Add</button>
          <button type="button" className="secondary" onClick={() => { setAdding(false); setDraft(''); }}>Cancel</button>
        </div>
      )}
    </div>
  );
}

/** Admin: rename / hide / show routes. */
export function AreaManager() {
  const client = useQueryClient();
  const areas = useAreas();
  const [edit, setEdit] = useState<Record<string, string>>({});
  async function patch(id: string, body: object, msg: string) {
    try {
      await api(`/areas/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
      toast(msg);
      setEdit((x) => { const y = { ...x }; delete y[id]; return y; });
      await client.invalidateQueries();
    } catch (e) { toast((e as Error).message); }
  }
  return (
    <div className="panel area-manager">
      <div className="panel-head"><h3><MapPin size={16} /> Routes / Areas · ප්‍රදේශ</h3></div>
      <AreaPicker name="_unused" canCreate />
      <ul className="area-list">
        {(areas.data || []).map((a) => (
          <li key={a.id} className={a.active ? '' : 'off'}>
            <input value={edit[a.id] ?? a.name} onChange={(e) => setEdit((x) => ({ ...x, [a.id]: e.target.value }))} aria-label={`Route name ${a.name}`} />
            <span className="muted small">{a.customers} shops</span>
            {edit[a.id] !== undefined && edit[a.id] !== a.name && <button type="button" className="primary small" onClick={() => patch(a.id, { name: edit[a.id].trim() }, 'Route renamed')}><Save size={14} /> Save</button>}
            <button type="button" className="secondary small" onClick={() => patch(a.id, { active: !a.active }, a.active ? 'Route hidden' : 'Route shown')}>{a.active ? 'Hide' : 'Show'}</button>
          </li>
        ))}
        {!areas.data?.length && <li className="muted">No routes yet. Add Colombo, Galle, Matara…</li>}
      </ul>
    </div>
  );
}
