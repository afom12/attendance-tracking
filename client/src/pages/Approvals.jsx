import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useLoad, usePrefs, Page, Modal, Avatar, ErrorNote, Empty, useAction, Tabs, Icon, hours, FLAG_TEXT } from '../lib.jsx';
import { StatusChip } from '../status.jsx';
import { Documents, StandIn } from './Hr.jsx';
import { DeptSelect } from './Team.jsx';

// ---------- Approvals: everything waiting for this person to decide, with what they need to decide it ----------
// One list, oldest first, filtered by type, department, person and date. Decide one by one or in bulk; every item of
// a bulk action is checked on the server like a single decision (nobody decides their own). "Decided" shows the
// last 90 days, read only.

const KINDS = {
  leave: { label: 'Leave', one: 'Leave', about: 'Days off asked for', icon: 'plane', tone: 'var(--s-leave)', path: '/leave/requests' },
  permissions: { label: 'Permission', one: 'Permission', about: 'A few hours away in a day', icon: 'clock', tone: 'var(--violet)', path: '/permissions' },
  overtime: { label: 'Overtime', one: 'Overtime', about: 'Time worked after the end of the day', icon: 'hourglass', tone: 'var(--s-late)', path: '/overtime' },
  corrections: { label: 'Corrections', one: 'Correction', about: 'Check-in or check-out times to fix', icon: 'edit', tone: 'var(--s-present)', path: '/corrections' },
};
const keyOf = x => `${x.kind}:${x.id}`;
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const match = (s, ...fields) => !s || fields.some(f => String(f ?? '').toLowerCase().includes(s));

function KindTag({ kind }) {
  return <span className="kind-tag" style={{ '--tone': KINDS[kind].tone }}><Icon name={KINDS[kind].icon} />{KINDS[kind].one}</span>;
}
// Waiting time: plain for the first three days, amber after 3, red after 7.
function WaitTag({ days }) {
  const cls = days > 7 ? 'bad' : days > 3 ? 'warn' : '';
  return <span className={'tag ' + cls}>{days === 0 ? 'Sent today' : `Waiting ${plural(days, 'day')}`}</span>;
}
const Fact = ({ label, children, wide }) => <div className={'fact' + (wide ? ' wide' : '')}><dt>{label}</dt><dd>{children}</dd></div>;

// What the approver needs to know, per type, so they can decide on this page.
function Context({ x, openDocs, docsOpen, isHr }) {
  const { fmtDate, fmtTime, clock } = usePrefs();
  if (x.kind === 'leave') {
    const left = x.balance?.left_after;
    return <dl className="facts">
      <Fact label="Type">{x.leave_type}</Fact>
      <Fact label="Dates">{fmtDate(x.start_date)}{x.end_date !== x.start_date && ` – ${fmtDate(x.end_date)}`}{x.half && `, ${x.half === 'am' ? 'morning' : 'afternoon'} only`}</Fact>
      <Fact label="Days">{x.half ? '½' : x.days}</Fact>
      <Fact label="Balance after">{x.balance ? left < 0
        ? <span className="tag bad">Goes below 0: {left} of {x.balance.entitled} days</span>
        : <span>{left} of {x.balance.entitled} days left</span> : '–'}</Fact>
      {x.reason && <Fact label="Reason" wide>{x.reason}</Fact>}
      {(x.also_away?.length > 0 || x.requires_attachment || x.documents > 0) && <Fact label="Also note" wide><span className="tags">
        {x.also_away?.length > 0 && <span className="tag warn" title={x.also_away.join(', ')}>Also away then: {x.also_away.slice(0, 2).join(', ')}{x.also_away.length > 2 && ` +${x.also_away.length - 2}`}</span>}
        {x.documents > 0 && <button className="tag good as-button" onClick={openDocs} aria-expanded={docsOpen}>{plural(x.documents, 'document')} attached</button>}
        {x.requires_attachment && !x.documents && <span className="tag bad">Document not attached yet{isHr ? ': approving asks you to confirm you saw it' : ''}</span>}
      </span></Fact>}
    </dl>;
  }
  if (x.kind === 'permissions') return <dl className="facts">
    <Fact label="Date">{fmtDate(x.date)}</Fact>
    <Fact label="Away">{clock(x.from_min)} – {clock(x.to_min)} ({hours(x.to_min - x.from_min)} h)</Fact>
    <Fact label="Reason" wide>{x.reason}</Fact>
  </dl>;
  if (x.kind === 'overtime') return <dl className="facts">
    <Fact label="Date">{fmtDate(x.date)}</Fact>
    <Fact label="Shift ends">{x.shift_end_min != null ? clock(x.shift_end_min) : '–'}</Fact>
    <Fact label="Checked out">{x.check_out ? fmtTime(x.check_out) : '–'}</Fact>
    <Fact label="Worked that day">{x.worked_min ? `${hours(x.worked_min)} h` : '–'}</Fact>
    <Fact label="Claimed">{x.overtime_min} min</Fact>
  </dl>;
  // Correction: the record now beside what the person asks for; the changed times stand out.
  const r = x.record;
  const now = { in: r?.check_in ? fmtTime(r.check_in) : null, out: r?.check_out ? fmtTime(r.check_out) : null };
  const ask = t => t ? t.replace(/^(\d):/, '0$1:') : null;
  return <dl className="facts">
    <Fact label="Date">{fmtDate(x.date)}</Fact>
    <Fact label="Record now">{r ? <span className="cmp">In <b>{now.in || 'none'}</b> · Out <b>{now.out || 'none'}</b> <StatusChip status={r.status} />{r.flag && <span className="tag warn">{FLAG_TEXT[r.flag]}</span>}</span> : 'Nothing recorded'}</Fact>
    <Fact label="Asks for">{x.requested_in && <span className="cmp">In <b className="changed">{ask(x.requested_in)}</b></span>}{x.requested_in && x.requested_out && ' · '}
      {x.requested_out && <span className="cmp">Out <b className="changed">{ask(x.requested_out)}</b></span>}</Fact>
    <Fact label="Reason" wide>{x.reason}</Fact>
  </dl>;
}

// One request: approve at once, or reject with a reason the employee will see. Overtime can be approved in part.
function Decide({ x, isHr, onDone }) {
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const [minutes, setMinutes] = useState(x.overtime_min);
  const act = useAction();
  const send = (approve, extra = {}) => act.run(async () => {
    await api(`${KINDS[x.kind].path}/${x.id}/decide`, { method: 'POST', body: { approve, note, ...extra } }); onDone();
  });
  const approve = () => {
    if (x.kind === 'overtime') return send(true, { minutes });
    // Leave that needs a document and has none: HR may approve after seeing the paper, and says so.
    if (x.kind === 'leave' && x.requires_attachment && !x.documents && isHr) {
      const why = window.prompt(`${x.leave_type} leave needs a document and none is attached. If you have seen the paper yourself, write that here to approve.`);
      return why?.trim() ? send(true, { document_waived: why.trim() }) : null;
    }
    return send(true);
  };
  if (rejecting) return <form className="inline decide" onSubmit={e => { e.preventDefault(); send(false); }}>
    <input autoFocus placeholder="Reason for the employee (required)" value={note} onChange={e => setNote(e.target.value)} required aria-label="Reason for rejecting" />
    <button className="danger" disabled={act.busy || !note.trim()}>Reject</button><button type="button" className="quiet" onClick={() => setRejecting(false)}>Back</button>
    <ErrorNote>{act.error}</ErrorNote>
  </form>;
  return <div className="decide">
    {x.kind === 'overtime' && <label className="mins"><input type="number" min="1" max={x.overtime_min} value={minutes} onChange={e => setMinutes(e.target.value)} aria-label="Minutes to approve" /><span>min</span></label>}
    <button onClick={() => setRejecting(true)}>Reject</button>
    <button className="primary" onClick={approve} disabled={act.busy}>Approve</button>
    <ErrorNote>{act.error}</ErrorNote>
  </div>;
}

// Approve or reject many: asks first, showing the count; rejecting needs one reason, sent to everyone concerned.
function BulkConfirm({ approve, items, onClose, onDone }) {
  const [note, setNote] = useState('');
  const act = useAction();
  const byKind = Object.keys(KINDS).map(k => [k, items.filter(x => x.kind === k).length]).filter(([, n]) => n);
  const docs = items.filter(x => x.kind === 'leave' && x.requires_attachment && !x.documents).length;
  const go = e => { e.preventDefault(); act.run(async () => {
    const r = await api('/approvals/bulk', { method: 'POST', body: { approve, note, items: items.map(x => ({ kind: x.kind, id: x.id })) } });
    onDone(r);
  }); };
  return <Modal title={`${approve ? 'Approve' : 'Reject'} ${plural(items.length, 'request')}?`} onClose={onClose}>
    <form className="form" onSubmit={go}>
      <ul className="bulk-sum">{byKind.map(([k, n]) => <li key={k}><KindTag kind={k} /> <b>{n}</b></li>)}</ul>
      {approve && items.some(x => x.kind === 'overtime') && <p className="hint">Overtime is approved in full (all the minutes claimed). To approve part of it, use that row's own Approve.</p>}
      {approve && docs > 0 && <p className="notice">{plural(docs, 'leave request')} need{docs === 1 ? 's' : ''} a document that is not attached. {docs === 1 ? 'It' : 'They'} will be left waiting; approve {docs === 1 ? 'it' : 'them'} one by one after seeing the paper.</p>}
      {!approve && <label className="field"><span>Reason for the employees (required, each one is told)</span>
        <textarea autoFocus rows="3" value={note} onChange={e => setNote(e.target.value)} required /></label>}
      <p className="hint">Each request is checked again before it is decided. Any that are not yours to decide are left as they are and listed afterwards.</p>
      <ErrorNote>{act.error}</ErrorNote>
      <div className="row-end"><button type="button" onClick={onClose}>Cancel</button>
        <button className={approve ? 'primary' : 'danger'} disabled={act.busy || (!approve && !note.trim())}>{act.busy ? 'Working…' : `${approve ? 'Approve' : 'Reject'} ${items.length}`}</button></div>
    </form>
  </Modal>;
}

function WaitingList({ user, onDone }) {
  const [data, reload, error] = useLoad('/approvals');
  const [kind, setKind] = useState('');
  const [dept, setDept] = useState('');
  const [find, setFind] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [picked, setPicked] = useState(() => new Set());
  const [bulk, setBulk] = useState(null);
  const [result, setResult] = useState(null);
  const [docs, setDocs] = useState(null);
  const isHr = ['hr', 'admin'].includes(user?.role);
  const items = data?.items || [];
  const s = find.trim().toLowerCase();
  const shown = useMemo(() => items.filter(x => (!kind || x.kind === kind) && (!dept || String(x.department_id) === dept)
    && match(s, x.full_name, x.employee_no, x.department) && (!from || x.date >= from) && (!to || x.date <= to)), [items, kind, dept, s, from, to]);
  // Drop picks that are no longer shown (decided, or filtered away), so a bulk action only touches what is on screen.
  useEffect(() => { setPicked(p => { const keep = new Set(shown.map(keyOf)); const n = new Set([...p].filter(k => keep.has(k))); return n.size === p.size ? p : n; }); }, [shown]);
  const chosen = shown.filter(x => picked.has(keyOf(x)));
  const allOn = shown.length > 0 && chosen.length === shown.length;
  const toggle = x => setPicked(p => { const n = new Set(p); n.has(keyOf(x)) ? n.delete(keyOf(x)) : n.add(keyOf(x)); return n; });
  const done = () => { reload(); onDone?.(); };
  const names = Object.fromEntries(items.map(x => [keyOf(x), x.full_name]));
  const filtered = kind || dept || s || from || to;
  return <>
    <div className="stats appr-cards">
      <button className={'stat kpi reg-card' + (!kind ? ' on' : '')} style={{ '--tone': 'var(--brand)' }} onClick={() => setKind('')} aria-pressed={!kind}>
        <span className="top">All<span className="ic"><Icon name="check" /></span></span><span className="value">{items.length}</span><span className="sub">Everything waiting for you</span></button>
      {Object.entries(KINDS).map(([k, v]) => <button key={k} className={'stat kpi reg-card' + (kind === k ? ' on' : '')} style={{ '--tone': v.tone }}
        onClick={() => setKind(kind === k ? '' : k)} aria-pressed={kind === k}>
        <span className="top">{v.label}<span className="ic"><Icon name={v.icon} /></span></span><span className="value">{data?.counts[k] ?? '–'}</span>
        <span className="sub">{v.about}</span></button>)}
    </div>

    <div className="reg-tools">
      <DeptSelect user={user} value={dept} onChange={setDept} />
      <input type="search" placeholder="Find a name, ID or department" value={find} onChange={e => setFind(e.target.value)} aria-label="Find a person" />
      <label className="date-range"><span>From</span><input type="date" value={from} onChange={e => setFrom(e.target.value)} aria-label="From date" /></label>
      <label className="date-range"><span>To</span><input type="date" value={to} min={from || undefined} onChange={e => setTo(e.target.value)} aria-label="To date" /></label>
      {filtered && <button className="quiet" onClick={() => { setKind(''); setDept(''); setFind(''); setFrom(''); setTo(''); }}>Clear filters ✕</button>}
    </div>

    {result && <div className={'notice bulk-result' + (result.refused ? ' warn' : '')} role="status">
      <strong>{plural(result.done, 'request')} {result.approve ? 'approved' : 'rejected'}.</strong>
      {result.refused > 0 && <> {plural(result.refused, 'request was', 'requests were')} left as they are:
        <ul>{result.results.filter(r => !r.ok).map(r => <li key={r.kind + r.id}>{names[`${r.kind}:${r.id}`] || 'A request'} ({KINDS[r.kind]?.one.toLowerCase() || 'unknown'}): {r.error}</li>)}</ul></>}
      <button className="quiet" onClick={() => setResult(null)} aria-label="Close">✕</button>
    </div>}

    <section className="panel appr-panel">
      <div className="bulk-bar">
        <label className="check"><input type="checkbox" checked={allOn} disabled={!shown.length} onChange={() => setPicked(allOn ? new Set() : new Set(shown.map(keyOf)))} />
          Select all shown ({shown.length})</label>
        <span className="soft">{chosen.length ? `${chosen.length} selected` : 'Tick requests to decide them together'}</span>
        <span className="push" />
        <button disabled={!chosen.length} onClick={() => setBulk(false)}>Reject selected</button>
        <button className="primary" disabled={!chosen.length} onClick={() => setBulk(true)}>Approve selected</button>
      </div>
      <ErrorNote>{error}</ErrorNote>
      {!data ? <div className="skeleton" /> : shown.length ? <ul className="appr">{shown.map(x => <li key={keyOf(x)} className={picked.has(keyOf(x)) ? 'picked' : ''} style={{ '--tone': KINDS[x.kind].tone }}>
        <input type="checkbox" checked={picked.has(keyOf(x))} onChange={() => toggle(x)} aria-label={`Select ${KINDS[x.kind].one.toLowerCase()} of ${x.full_name}`} />
        <Avatar name={x.full_name} />
        <div className="grow">
          <div className="appr-head"><Link className="name" to={`/people/${x.employee_id}`}>{x.full_name}</Link>
            <small>{[x.employee_no, x.department].filter(Boolean).join(' · ')}</small><KindTag kind={x.kind} /><WaitTag days={x.waiting_days} /></div>
          <Context x={x} isHr={isHr} docsOpen={docs === keyOf(x)} openDocs={() => setDocs(docs === keyOf(x) ? null : keyOf(x))} />
          {docs === keyOf(x) && <div className="below"><Documents request={x} /></div>}
        </div>
        <Decide x={x} isHr={isHr} onDone={done} />
      </li>)}</ul> : <Empty>{items.length ? 'Nothing matches these filters.' : 'Nothing is waiting for you.'}</Empty>}
      {data && items.length > 0 && <p className="hint reg-foot">Oldest first. {shown.length} of {items.length} shown{filtered ? ' (filtered)' : ''}. Dates are the day the request is about; "Waiting" counts from when it was sent (overtime: from the day it was worked).</p>}
    </section>
    {bulk !== null && <BulkConfirm approve={bulk} items={chosen} onClose={() => setBulk(null)}
      onDone={r => { setBulk(null); setResult({ ...r, approve: bulk }); done(); }} />}
    {user && <StandIn user={user} />}
  </>;
}

// Decisions of the last 90 days: read only.
function Decided({ user }) {
  const { fmtDate, fmtStamp, clock } = usePrefs();
  const [rows, , error] = useLoad('/approvals/decided?days=90');
  const [kind, setKind] = useState('');
  const [find, setFind] = useState('');
  const [result, setResult] = useState('');
  const s = find.trim().toLowerCase();
  const shown = (rows || []).filter(r => (!kind || r.kind === kind) && (!result || r.status === result) && match(s, r.full_name, r.employee_no, r.department, r.decided_by_name));
  const what = r => r.kind === 'leave' ? `${r.leave_type}, ${fmtDate(r.date)}${r.end_date !== r.date ? ` – ${fmtDate(r.end_date)}` : ''} (${r.half ? '½ day' : plural(+r.days, 'day')})`
    : r.kind === 'permissions' ? `${fmtDate(r.date)}, ${clock(r.from_min)} – ${clock(r.to_min)}`
    : r.kind === 'overtime' ? `${fmtDate(r.date)}, ${r.overtime_min} min${r.status === 'approved' && r.overtime_ok_min !== r.overtime_min ? ` (${r.overtime_ok_min} approved)` : ''}`
    : `${fmtDate(r.date)}: ${[r.requested_in && `in ${r.requested_in}`, r.requested_out && `out ${r.requested_out}`].filter(Boolean).join(', ')}`;
  const RESULT = { approved: ['approved', 'Approved'], rejected: ['rejected', 'Rejected'], cancelled: ['off', 'Approved, later cancelled'] };
  return <>
    <div className="reg-tools">
      <select value={kind} onChange={e => setKind(e.target.value)} aria-label="Type"><option value="">All types</option>{Object.entries(KINDS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}</select>
      <select value={result} onChange={e => setResult(e.target.value)} aria-label="Result"><option value="">Approved and rejected</option><option value="approved">Approved</option><option value="rejected">Rejected</option></select>
      <input type="search" placeholder="Find a name, ID, department or who decided" value={find} onChange={e => setFind(e.target.value)} aria-label="Find" />
    </div>
    <section className="panel appr-panel">
      <ErrorNote>{error}</ErrorNote>
      {!rows ? <div className="skeleton" /> : shown.length ? <div className="table-wrap flat"><table className="decided">
        <thead><tr><th>Decided</th><th>Employee</th><th>Request</th><th>Result</th><th>Decided by</th><th>Reason</th></tr></thead>
        <tbody>{shown.map(r => <tr key={r.kind + r.id}>
          <td className="nowrap">{fmtStamp(r.decided_at)}</td>
          <td><Link className="who" to={`/people/${r.employee_id}`}><Avatar name={r.full_name} /><div><strong>{r.full_name}</strong><small>{[r.employee_no, r.department].filter(Boolean).join(' · ')}</small></div></Link></td>
          <td><KindTag kind={r.kind} /><div className="what">{what(r)}</div></td>
          <td><span className={'status status-' + RESULT[r.status]?.[0]}>{RESULT[r.status]?.[1] || r.status}</span></td>
          <td className="nowrap">{r.decided_by_name}{r.decided_by_name === user?.full_name && <small className="soft"> (you)</small>}</td>
          <td className="reason">{r.note || <span className="soft">–</span>}</td>
        </tr>)}</tbody>
      </table></div> : <Empty>{rows.length ? 'Nothing matches.' : 'No decisions in the last 90 days.'}</Empty>}
      {rows && <p className="hint reg-foot">The last 90 days, newest first. {shown.length} of {rows.length} shown. Read only.</p>}
    </section>
  </>;
}

export function Approvals({ user, onDone }) {
  const { t } = usePrefs();
  const [tab, setTab] = useState('Waiting');
  return <Page wide title={t('Approvals')} hint="Requests that are yours to decide, oldest first. Nobody decides their own."
    actions={<Tabs tabs={['Waiting', 'Decided']} value={tab} onChange={setTab} />}>
    {tab === 'Waiting' ? <WaitingList user={user} onDone={onDone} /> : <Decided user={user} />}
  </Page>;
}
