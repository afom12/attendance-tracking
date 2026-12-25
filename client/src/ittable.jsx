// A table for the IT pages (User management, Monitor): click a column heading to sort by it, again to reverse.
// On a phone each row becomes a small card (it.css), every value with its column name.
import { useMemo, useState } from 'react';
import './it.css';

// columns: [{ key, label, value?: row => sortable value, render?: row => node, sort?: false, className? }]
export function SortTable({ columns, rows, rowKey = r => r.id, initial = null, empty = 'Nothing to show.', caption }) {
  const [sort, setSort] = useState(initial || { key: columns[0].key, dir: 1 });
  const col = columns.find(c => c.key === sort.key);
  const sorted = useMemo(() => {
    if (!col) return rows;
    const val = col.value || (r => r[col.key]);
    const norm = v => (v == null || v === '' ? null : typeof v === 'string' ? v.toLowerCase() : typeof v === 'boolean' ? +v : v instanceof Date ? +v : v);
    return [...rows].sort((a, b) => {
      const x = norm(val(a)), y = norm(val(b));
      if (x === y) return 0;
      if (x === null) return 1;          // empty values last, whichever way
      if (y === null) return -1;
      return (x < y ? -1 : 1) * sort.dir;
    });
  }, [rows, sort, col]);
  const by = key => setSort(s => ({ key, dir: s.key === key ? -s.dir : 1 }));
  return (
    <div className="table-wrap it-table">
      <table>
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead><tr>{columns.map(c => (
          <th key={c.key} className={c.className} aria-sort={sort.key === c.key ? (sort.dir > 0 ? 'ascending' : 'descending') : undefined}>
            {c.sort === false ? c.label : <button className="it-sort" onClick={() => by(c.key)}>
              {c.label}<span aria-hidden="true">{sort.key === c.key ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''}</span></button>}
          </th>))}</tr></thead>
        <tbody>
          {sorted.map(r => <tr key={rowKey(r)}>{columns.map(c => <td key={c.key} data-label={c.label} className={c.className}>{c.render ? c.render(r) : (r[c.key] ?? '—')}</td>)}</tr>)}
          {!sorted.length && <tr><td colSpan={columns.length} className="it-empty">{empty}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

// A status with a word and a mark, never colour alone. tone: ok | warn | bad | off
export const Chip = ({ tone = 'off', children }) => <span className={'it-chip it-' + tone}><b aria-hidden="true">{{ ok: '✓', warn: '!', bad: '✕', off: '–' }[tone]}</b>{children}</span>;

// Copy text, with a fallback for browsers that do not allow the clipboard.
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall back below */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  return ok;
}
