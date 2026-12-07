import { Fragment, useState } from 'react';
import { Link, useParams, useNavigate } from 'react-router-dom';
import { useLoad, usePrefs, Avatar, Chip, Empty, ErrorNote, hours, todayISO } from '../lib.jsx';

// One person's page, opened from the dashboard: who they are, how the last 30 days went, their days,
// leave and latest punches. Everything comes from endpoints that already check the viewer may see this person.

const ROLE = { employee: 'Employee', supervisor: 'Supervisor', hr: 'HR', admin: 'Administrator', management: 'Management' };
const EMPLOYMENT = { probation: 'On probation', permanent: 'Permanent', not_confirmed: 'Probation not confirmed' };
const FLAG = { missing_in: 'No arrival recorded', missing_out: 'No departure recorded', unscheduled: 'Not a working day', field: 'Recorded outside the office' };
const SOURCE = { device: 'Fingerprint', hikvision: 'Fingerprint', phone: 'Phone, in the office', 'phone-field': 'Phone, outside', import: 'Imported' };
const addDaysISO = (iso, n) => new Date(Date.parse(iso) + n * 864e5).toISOString().slice(0, 10);

export default function Person() {
  const { id } = useParams();
  const go = useNavigate();
  const { fmtDate, fmtTime, fmtStamp } = usePrefs();
  const [to, setTo] = useState(todayISO());
  const [from, setFrom] = useState(addDaysISO(todayISO(), -29));
  const [p, , err] = useLoad(`/employees/${id}/profile`);
  const [days] = useLoad(`/attendance?employee_id=${id}&from=${from}&to=${to}`);
  const [balances] = useLoad(`/leave/balances?employee_id=${id}`);
  const [leave] = useLoad(`/leave/requests?employee_id=${id}`);

  if (err) return <section className="page"><ErrorNote>{err}</ErrorNote><p><button className="quiet" onClick={() => go(-1)}>‹ Back</button></p></section>;
  if (!p) return <section className="page"><p className="hint">Loading…</p></section>;
  const s = p.summary;
  const fact = (label, value) => value != null && value !== '' && <><dt>{label}</dt><dd>{value}</dd></>;

  return (
    <section className="page wide">
      <p><button className="quiet" onClick={() => go(-1)}>‹ Back</button></p>
      <header className="page-head">
        <div className="person-head">
          <Avatar name={p.full_name} />
          <div>
            <h1>{p.full_name}</h1>
            <p className="hint">{[p.employee_no, p.department || 'No department', ROLE[p.role] || p.role].filter(Boolean).join(' · ')}
              {!p.active && ' · No longer working here'}</p>
          </div>
        </div>
      </header>

      <div className="person-grid">
        <div className="card span-4">
          <h2>Details</h2>
          <dl className="facts">
            {fact('Employee ID', p.employee_no)}
            {fact('Reader number', p.fingerprint_id)}
            {fact('Department', p.department || 'None yet')}
            {fact('Role', ROLE[p.role] || p.role)}
            {fact('Employment', EMPLOYMENT[p.employment_status] || p.employment_status)}
            {p.employment_status === 'probation' && fact('Probation ends', p.probation_end && fmtDate(p.probation_end))}
            {fact('Started', p.hire_date && fmtDate(p.hire_date))}
            {fact('Working hours', p.shift || 'Company default')}
            {fact('Email', p.email)}
            {fact('Phone', p.phone)}
            {fact('Attendance', p.track_attendance ? 'Tracked' : 'Not tracked')}
            {!p.active && fact('Left on', p.left_on && fmtDate(p.left_on))}
            {!p.active && fact('Reason', p.left_reason)}
          </dl>
        </div>

        <div className="card span-8">
          <h2>Last 30 days</h2>
          <div className="mini-stats">
            <div><b>{s.present}</b><small>Days in</small></div>
            <div><b>{s.late}</b><small>Days late ({s.late_min} min)</small></div>
            <div><b>{s.absent}</b><small>Days absent</small></div>
            <div><b>{s.leave}</b><small>Days on leave</small></div>
            <div><b>{s.incomplete}</b><small>Days to fix</small></div>
            <div><b>{hours(s.worked_min)}</b><small>Hours worked</small></div>
            <div><b>{hours(s.overtime_min)}</b><small>Approved overtime (h)</small></div>
          </div>
        </div>

        <div className="card span-8">
          <h2>Days</h2>
          <div className="filters">
            <label>From <input type="date" value={from} max={to} onChange={e => e.target.value && setFrom(e.target.value)} /></label>
            <label>To <input type="date" value={to} min={from} max={todayISO()} onChange={e => e.target.value && setTo(e.target.value)} /></label>
          </div>
          {days?.length ? <div className="table-wrap flat"><table>
            <thead><tr><th>Date</th><th>Status</th><th>In</th><th>Break</th><th>Out</th><th className="num">Worked (h)</th><th className="num">Late (min)</th><th>Note</th></tr></thead>
            <tbody>{days.map(a => <tr key={a.id}>
              <td>{fmtDate(a.date)}</td><td><Chip status={a.status} /></td>
              <td>{a.check_in ? fmtTime(a.check_in) : '—'}</td>
              <td>{a.break_out ? <>{fmtTime(a.break_out)}–{a.break_in ? fmtTime(a.break_in) : '?'}{a.long_break_min > 0 && <small className="late"> +{a.long_break_min} min</small>}</> : '—'}</td>
              <td>{a.check_out ? fmtTime(a.check_out) : '—'}</td>
              <td className="num">{hours(a.worked_min || 0)}</td><td className="num">{a.late_min || ''}</td>
              <td>{[a.flag && FLAG[a.flag], a.manual && 'Edited by HR', a.note].filter(Boolean).join(' · ')}</td></tr>)}</tbody>
          </table></div> : days && <Empty>No days recorded in this period.</Empty>}
        </div>

        <div className="card span-4">
          <h2>Latest punches</h2>
          {p.punches.length ? <ul className="list">{p.punches.map(x => <li key={x.id}>
            <div className="grow"><strong>{fmtStamp(x.punched_at)}</strong><small>{x.device || SOURCE[x.source] || x.source}{x.note ? ` · ${x.note}` : ''}</small></div></li>)}</ul>
            : <p className="hint">No punches recorded yet.</p>}
        </div>

        <div className="card span-4">
          <h2>Leave left this year</h2>
          {balances?.length ? <dl className="facts">{balances.map(b => <Fragment key={b.leave_type_id}><dt>{b.name}</dt>
            <dd>{b.remaining} of {b.entitled} days{b.pending > 0 ? ` (${b.pending} waiting)` : ''}</dd></Fragment>)}</dl>
            : balances && <p className="hint">No leave types set up.</p>}
        </div>

        <div className="card span-8">
          <h2>Leave requests</h2>
          {leave?.length ? <div className="table-wrap flat"><table>
            <thead><tr><th>Type</th><th>From</th><th>To</th><th className="num">Days</th><th>Status</th></tr></thead>
            <tbody>{leave.slice(0, 10).map(r => <tr key={r.id}><td>{r.leave_type}</td><td>{fmtDate(r.start_date)}</td><td>{fmtDate(r.end_date)}</td>
              <td className="num">{r.days}</td><td><Chip status={r.status} /></td></tr>)}</tbody>
          </table></div> : leave && <p className="hint">No leave requests.</p>}
          <p><Link to="/leave-calendar">Open the leave calendar ›</Link></p>
        </div>
      </div>
    </section>
  );
}
