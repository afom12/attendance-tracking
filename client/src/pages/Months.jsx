import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useLoad, usePrefs, Page, ErrorNote, Empty, useAction, Icon, hours } from '../lib.jsx';

// Month close (FR-64): check a finished month, close it, take the payroll file from it.
// A closed month cannot change until an administrator reopens it.
function MonthDetail({ month, user, onBack, onChanged }) {
  const { fmtStamp } = usePrefs();
  const [m, reload, error] = useLoad('/months/' + month);
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [reopening, setReopening] = useState(false);
  const act = useAction();
  const isHr = ['hr', 'admin'].includes(user.role);
  const done = () => { reload(); onChanged(); };
  const close = () => window.confirm('Close ' + m.name + '? After this, nothing in the month can change unless an administrator reopens it.')
    && act.run(async () => { await api('/months/' + month + '/close', { method: 'POST', body: { note } }); setNote(''); done(); });
  const reopen = e => { e.preventDefault(); act.run(async () => { await api('/months/' + month + '/reopen', { method: 'POST', body: { reason } }); setReason(''); setReopening(false); done(); }); };
  const back = <button className="link" onClick={onBack}>‹ Month close</button>;
  if (!m) return <Page wide title="Month close" hint={back}><ErrorNote>{error}</ErrorNote></Page>;
  const rows = m.rows || [];
  return (
    <Page wide title={m.name} hint={back}
      actions={m.closed && <a className="button primary" href={'/api/months/' + month + '/payroll.xlsx'}><Icon name="download" />Download payroll file</a>}>
      {m.closed ? (
        <div className="card month-state closed">
          <Icon name="lock" />
          <div className="grow"><strong>Closed{m.closed_by_name ? ' by ' + m.closed_by_name : ''} on {fmtStamp(m.closed_at)}</strong>
            <small>Nothing in this month can change. The payroll file holds the figures exactly as they were at closing.{m.note ? ' Note: ' + m.note : ''}</small></div>
          {user.role === 'admin' && !reopening && <button onClick={() => setReopening(true)}>Reopen</button>}
        </div>
      ) : (
        <div className="card month-state">
          <Icon name={m.checks.can_close ? 'check' : 'alert'} />
          <div className="grow"><strong>{m.checks.can_close ? 'Everything is settled. The month can be closed.' : 'Not ready to close yet'}</strong>
            <small>{m.reopened_at ? 'Reopened by ' + (m.reopened_by_name || 'an administrator') + ' on ' + fmtStamp(m.reopened_at) + ': ' + m.reopen_reason + '. ' : ''}
              {m.checks.can_close ? 'Closing fixes the figures below for payroll.' : 'Settle each point below first. The links take you there.'}</small></div>
        </div>
      )}
      {reopening && <form className="card month-form" onSubmit={reopen}>
        <label className="field"><span>Why is {m.name} reopened? This is kept in the change history, and HR is told.</span>
          <input autoFocus value={reason} onChange={e => setReason(e.target.value)} required /></label>
        <div className="row-end"><button type="button" className="quiet" onClick={() => setReopening(false)}>Cancel</button><button className="danger-fill" disabled={act.busy}>Reopen {m.name}</button></div>
      </form>}
      {!m.closed && m.checks.blocking.length > 0 && <ul className="list todo">
        {m.checks.blocking.map(b => <li key={b.key}><span className="dot bad" />
          <div className="grow"><strong>{b.text}</strong>{b.people?.length > 0 && <small>{b.people.join(', ')}{b.count > b.people.length ? ' and others' : ''}</small>}</div>
          {b.link && <Link className="button" to={b.link}>Open</Link>}</li>)}
      </ul>}
      {!m.closed && m.checks.warnings.map(w => <p key={w.key} className="notice">{w.text} {w.link && <Link to={w.link}>Look at them</Link>}</p>)}
      {!m.closed && m.checks.can_close && isHr && <div className="card month-form">
        <label className="field"><span>Note for the record (optional)</span><input value={note} onChange={e => setNote(e.target.value)} placeholder="For example: checked with every supervisor" /></label>
        <div className="row-end"><button className="primary" onClick={close} disabled={act.busy}><Icon name="lock" />{act.busy ? 'Closing…' : 'Close ' + m.name}</button></div>
      </div>}
      <ErrorNote>{act.error}</ErrorNote>

      <h2 className="section">{m.closed ? 'Figures fixed at closing' : 'Figures as they stand now'}</h2>
      {rows.length ? <div className="table-wrap"><table>
        <thead><tr><th>Person</th><th>Department</th><th className="num">Days worked</th><th className="num">Late</th><th className="num">Absent</th>
          <th className="num">Paid leave</th><th className="num">Unpaid leave</th><th className="num">Days without pay</th><th className="num">Hours worked</th><th className="num">Overtime approved</th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.id}>
          <td><strong>{r.full_name}</strong><br /><small>{r.employee_no}{r.left_on ? ' · left ' + r.left_on : ''}</small></td><td>{r.department || '—'}</td>
          <td className="num">{r.days_worked}</td><td className="num">{r.late_days + r.half_days || '—'}</td><td className="num">{r.absent_days || '—'}</td>
          <td className="num">{r.paid_leave_days || '—'}</td><td className="num">{r.unpaid_leave_days || '—'}</td>
          <td className="num">{r.unpaid_days ? <b className="none-left">{r.unpaid_days}</b> : '—'}</td>
          <td className="num">{hours(r.worked_min)}</td>
          <td className="num">{r.overtime_approved_min ? hours(r.overtime_approved_min) + ' h' : '—'}{r.overtime_min > r.overtime_approved_min && <small> of {hours(r.overtime_min)}</small>}</td></tr>)}</tbody>
      </table></div> : <Empty>Nothing was recorded in this month.</Empty>}
    </Page>
  );
}

export default function Months({ user }) {
  const { fmtStamp } = usePrefs();
  const [rows, reload, error] = useLoad('/months');
  const [open, setOpen] = useState(null);
  if (open) return <MonthDetail month={open} user={user} onBack={() => setOpen(null)} onChanged={reload} />;
  const tag = m => m.closed ? ['good', 'Closed'] : m.status === 'running' ? ['', 'Still running'] : m.can_close ? ['warn', 'Ready to close'] : ['bad', m.to_settle + ' to settle'];
  return (
    <Page title="Month close" hint="When a month is over and checked, close it. A closed month cannot change, and the payroll file is taken from it.">
      <ErrorNote>{error}</ErrorNote>
      {rows?.length ? <ul className="list">{rows.map(m => { const [tone, text] = tag(m); return (
        <li key={m.month} className="click" onClick={() => setOpen(m.month)} onKeyDown={e => e.key === 'Enter' && setOpen(m.month)} tabIndex={0} role="button">
          <div className="grow"><strong>{m.name}</strong>
            <small>{m.closed ? 'Closed' + (m.closed_by_name ? ' by ' + m.closed_by_name : '') + ' on ' + fmtStamp(m.closed_at)
              : m.reopened_at ? 'Reopened by ' + (m.reopened_by_name || 'an administrator') + ': ' + m.reopen_reason
              : m.status === 'running' ? 'Can be closed from the day after it ends' : m.can_close ? 'Everything is settled' : 'Open it to see what is still waiting'}</small></div>
          <div className="side"><span className={'tag ' + tone}>{text}</span><span className="chev" aria-hidden="true">›</span></div>
        </li>); })}</ul> : rows && <Empty>No months to show yet.</Empty>}
    </Page>
  );
}
