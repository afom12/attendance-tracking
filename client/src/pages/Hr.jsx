// Screens for the HR workflow: permissions, leave documents, overtime, standing in, employee import, Ethiopian holidays.
import { useState } from 'react';
import { api, useLoad, usePrefs, Chip, Modal, Avatar, Field, ErrorNote, Empty, useAction, todayISO, Icon } from '../lib.jsx';

const clock = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const fileSize = n => n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
// A chosen file as base64 text, which is how the server takes documents and Excel files.
export const fileToBase64 = file => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1] || '');
  r.onerror = () => reject(new Error('The file could not be read'));
  r.readAsDataURL(file);
});

// ---------- Permission: a few hours off inside a working day ----------
export function PermissionForm({ employeeId, route, onDone }) {
  const [f, setF] = useState({ date: todayISO(), from: '', to: '', reason: '' });
  const act = useAction();
  const submit = e => { e.preventDefault(); act.run(async () => { await api('/permissions', { method: 'POST', body: { ...f, employee_id: employeeId } }); onDone(); }); };
  return (
    <form onSubmit={submit} className="form">
      <p className="hint">For a few hours away during a working day, such as an appointment. For half a day or more, ask for leave.</p>
      <Field label="Day"><input type="date" value={f.date} onChange={e => setF({ ...f, date: e.target.value })} required /></Field>
      <div className="two">
        <Field label="Away from"><input type="time" value={f.from} onChange={e => setF({ ...f, from: e.target.value })} required /></Field>
        <Field label="Back at"><input type="time" value={f.to} onChange={e => setF({ ...f, to: e.target.value })} required /></Field>
      </div>
      <Field label="Reason"><input value={f.reason} onChange={e => setF({ ...f, reason: e.target.value })} required /></Field>
      {route && <p className="route"><Icon name="check" />{route}</p>}
      <ErrorNote>{act.error}</ErrorNote>
      <button className="primary" disabled={act.busy}>{employeeId ? 'Record this permission' : 'Send request'}</button>
    </form>
  );
}
export function MyPermissions({ rows, onChange }) {
  const { fmtDate } = usePrefs();
  const withdraw = async id => { await api('/permissions/' + id + '/cancel', { method: 'POST' }).catch(() => {}); onChange(); };
  if (!rows?.length) return null;
  return (<>
    <h2 className="section">My permissions</h2>
    <ul className="list">{rows.map(p => (
      <li key={p.id}>
        <div className="grow"><strong>{fmtDate(p.date)}, {clock(p.from_min)} to {clock(p.to_min)}</strong>
          <small>{p.reason}{p.decided_by_name && ' · ' + p.status + ' by ' + p.decided_by_name}{p.decision_note && p.decision_note !== 'Recorded by HR' && ' · "' + p.decision_note + '"'}</small></div>
        <div className="side"><Chip status={p.status} />{p.status === 'pending' && <button className="quiet" onClick={() => withdraw(p.id)}>Withdraw</button>}</div>
      </li>))}</ul>
  </>);
}

// ---------- Documents on a leave request ----------
export function Documents({ request, canAdd, canRemove, onChange }) {
  const [files, reload] = useLoad('/leave/requests/' + request.id + '/attachments');
  const act = useAction();
  const changed = () => { reload(); onChange?.(); };
  const add = e => {
    const file = e.target.files[0]; e.target.value = '';
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) return act.setError('The file is larger than 5 MB. Take a smaller photo or scan.');
    act.run(async () => { await api('/leave/requests/' + request.id + '/attachments', { method: 'POST', body: { name: file.name, data: await fileToBase64(file) } }); changed(); });
  };
  const remove = f => act.run(async () => { await api('/leave/requests/' + request.id + '/attachments/' + f.id, { method: 'DELETE' }); changed(); });
  return (
    <div className="docs">
      {files?.map(f => <span key={f.id} className="doc"><Icon name="file" /><a href={'/api/leave/requests/' + request.id + '/attachments/' + f.id}>{f.name}</a><small>{fileSize(f.size)}</small>
        {canRemove && <button className="link danger" onClick={() => remove(f)} aria-label={'Remove ' + f.name}>Remove</button>}</span>)}
      {files && !files.length && !canAdd && <small>No document attached.</small>}
      {canAdd && (files?.length || 0) < 5 && <label className="button quiet doc-add"><Icon name="plus" />{act.busy ? 'Sending…' : 'Add a document'}
        <input type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" onChange={add} disabled={act.busy} hidden /></label>}
      {canAdd && <small>PDF, JPG or PNG, up to 5 MB.</small>}
      <ErrorNote>{act.error}</ErrorNote>
    </div>
  );
}

// ---------- Approvals: permissions and overtime ----------
export function PermissionApprovals({ rows, Decision, onDone }) {
  const { fmtDate } = usePrefs();
  if (!rows?.length) return null;
  return (<>
    <h2>Permissions</h2>
    <ul className="list">{rows.map(p => (
      <li key={p.id}><Avatar name={p.full_name} />
        <div className="grow"><strong>{p.full_name} asks to be away from {clock(p.from_min)} to {clock(p.to_min)}</strong>
          <small>{fmtDate(p.date)}. {p.reason}</small></div>
        <div className="side"><Decision path="/permissions" id={p.id} onDone={onDone} /></div>
      </li>))}</ul>
  </>);
}
function OvertimeDecision({ row, onDone }) {
  const [minutes, setMinutes] = useState(row.overtime_min);
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const act = useAction();
  const send = approve => act.run(async () => { await api('/overtime/' + row.id + '/decide', { method: 'POST', body: { approve, minutes: approve ? minutes : undefined, note } }); onDone(); });
  if (rejecting) return (
    <form className="inline" onSubmit={e => { e.preventDefault(); send(false); }}>
      <input autoFocus placeholder="Reason for the employee" value={note} onChange={e => setNote(e.target.value)} required />
      <button className="danger" disabled={act.busy}>Reject</button><button type="button" className="quiet" onClick={() => setRejecting(false)}>Back</button>
      <ErrorNote>{act.error}</ErrorNote>
    </form>
  );
  return (<>
    <label className="mins"><input type="number" min="1" max={row.overtime_min} value={minutes} onChange={e => setMinutes(e.target.value)} aria-label="Minutes to approve" /><span>min</span></label>
    <button onClick={() => setRejecting(true)}>Reject</button><button className="primary" onClick={() => send(true)} disabled={act.busy}>Approve</button><ErrorNote>{act.error}</ErrorNote>
  </>);
}
export function OvertimeApprovals({ rows, onDone }) {
  const { fmtDate, fmtTime } = usePrefs();
  if (!rows?.length) return null;
  return (<>
    <h2>Overtime</h2>
    <p className="hint" style={{ marginBottom: '1rem' }}>Time worked after the end of the day. It counts for pay only when approved; you can approve part of it.</p>
    <ul className="list">{rows.map(o => (
      <li key={o.id}><Avatar name={o.full_name} />
        <div className="grow"><strong>{o.full_name} stayed {o.overtime_min} minutes after the end of the day</strong>
          <small>{fmtDate(o.date)}{o.check_out ? ', left at ' + fmtTime(o.check_out) : ''}</small></div>
        <div className="side"><OvertimeDecision row={o} onDone={onDone} /></div>
      </li>))}</ul>
  </>);
}

// ---------- Standing in: someone decides for an approver who is away ----------
export function StandIn({ user }) {
  const { fmtDate } = usePrefs();
  const [rows, reload] = useLoad('/delegations');
  const [people] = useLoad('/delegations/people');
  const [open, setOpen] = useState(false);
  const blank = { from_id: user.id, to_id: '', start_date: todayISO(), end_date: '', reason: '' };
  const [f, setF] = useState(blank);
  const act = useAction();
  const isHr = ['hr', 'admin'].includes(user.role);
  const submit = e => { e.preventDefault(); act.run(async () => { await api('/delegations', { method: 'POST', body: f }); setF(blank); setOpen(false); reload(); }); };
  const end = id => act.run(async () => { await api('/delegations/' + id + '/cancel', { method: 'POST' }); reload(); });
  return (
    <section className="stand-in">
      <h2>Away for a while?</h2>
      <p className="hint" style={{ marginBottom: '1rem' }}>Choose someone to decide requests in your place, so nobody waits for you. You can still decide yourself while they stand in.</p>
      {rows?.length > 0 && <ul className="list" style={{ marginBottom: '1rem' }}>{rows.map(g => (
        <li key={g.id}><div className="grow"><strong>{g.to_id === user.id ? 'You stand in for ' + g.from_name : g.from_id === user.id ? g.to_name + ' stands in for you' : g.to_name + ' stands in for ' + g.from_name}</strong>
          <small>{fmtDate(g.start_date)} to {fmtDate(g.end_date)}{g.reason ? ' · ' + g.reason : ''}{g.start_date > todayISO() ? ' · not started yet' : ''}</small></div>
          {(g.from_id === user.id || isHr) && <button className="quiet" onClick={() => end(g.id)} disabled={act.busy}>End it</button>}</li>))}</ul>}
      {!open ? <button onClick={() => setOpen(true)}><Icon name="users" />Choose a stand-in</button> : (
        <form className="card month-form form" onSubmit={submit}>
          {isHr && <Field label="Who is away?"><select value={f.from_id} onChange={e => setF({ ...f, from_id: +e.target.value })}>
            {people?.map(p => <option key={p.id} value={p.id}>{p.id === user.id ? 'Me' : p.full_name}</option>)}</select></Field>}
          <Field label="Who decides in their place?"><select value={f.to_id} onChange={e => setF({ ...f, to_id: +e.target.value })} required>
            <option value="">Choose…</option>{people?.filter(p => p.id !== +f.from_id).map(p => <option key={p.id} value={p.id}>{p.full_name}</option>)}</select></Field>
          <div className="two">
            <Field label="First day"><input type="date" value={f.start_date} onChange={e => setF({ ...f, start_date: e.target.value })} required /></Field>
            <Field label="Last day"><input type="date" min={f.start_date} value={f.end_date} onChange={e => setF({ ...f, end_date: e.target.value })} required /></Field>
          </div>
          <Field label="Reason (optional)"><input value={f.reason} onChange={e => setF({ ...f, reason: e.target.value })} /></Field>
          <ErrorNote>{act.error}</ErrorNote>
          <div className="row-end"><button type="button" className="quiet" onClick={() => setOpen(false)}>Cancel</button><button className="primary" disabled={act.busy}>Hand over</button></div>
        </form>)}
      {!open && <ErrorNote>{act.error}</ErrorNote>}
    </section>
  );
}

// ---------- Bring in many employees from a table ----------
export function ImportEmployees({ onClose, onDone }) {
  const [csv, setCsv] = useState('');
  const [file, setFile] = useState(null);
  const [report, setReport] = useState(null);
  const act = useAction();
  const body = async extra => {
    if (file && /\.xlsx$/i.test(file.name)) return { xlsx: await fileToBase64(file), ...extra };
    return { csv: file ? await file.text() : csv, ...extra };
  };
  const send = dry => act.run(async () => {
    const res = await fetch('/api/employees/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(await body({ dry_run: dry })) });
    const data = await res.json().catch(() => ({}));
    if (data.rows) setReport(data); else setReport(null);
    if (!res.ok && !data.rows) throw new Error(data.error || 'The table could not be read');
    if (data.saved) onDone();
  });
  const problems = report?.rows.filter(r => r.errors.length) || [];
  const download = () => {
    const text = 'Employee ID,Name,Temporary password\r\n' + report.created.map(c => [c.employee_no, '"' + c.full_name.replace(/"/g, '""') + '"', c.temp_password].join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' })); a.download = 'temporary_passwords.csv'; a.click();
  };
  if (report?.saved) return (
    <Modal title={report.created.length + ' employees added'} onClose={onClose}>
      <div className="form">
        <p className="notice">These temporary passwords are shown only now. Download the list, or copy it, and give each person theirs. Everyone chooses their own password at first login.</p>
        <div className="table-wrap"><table><thead><tr><th>Employee ID</th><th>Name</th><th>Temporary password</th></tr></thead>
          <tbody>{report.created.map(c => <tr key={c.employee_no}><td>{c.employee_no}</td><td>{c.full_name}</td><td><code>{c.temp_password}</code></td></tr>)}</tbody></table></div>
        <div className="row-end"><button onClick={download}><Icon name="download" />Download the list</button><button className="primary" onClick={onClose}>Done</button></div>
      </div>
    </Modal>
  );
  return (
    <Modal title="Add many employees" onClose={onClose}>
      <div className="form">
        <p className="hint">Fill in the template in Excel, then choose the file here. Or paste a table whose first line names the columns. Nothing is saved until every line is right.</p>
        <a className="button" href="/api/employees/import-template.xlsx"><Icon name="download" />Download the template</a>
        <Field label="Excel or CSV file"><input type="file" accept=".xlsx,.csv,text/csv" onChange={e => { setFile(e.target.files[0] || null); setReport(null); }} /></Field>
        {!file && <Field label="Or paste the table"><textarea rows="5" value={csv} onChange={e => { setCsv(e.target.value); setReport(null); }} placeholder={'Employee ID,Name,Department,Start date,Fingerprint ID\nE101,Abebe Kebede,Training,2026-01-05,101'} /></Field>}
        <ErrorNote>{act.error}</ErrorNote>
        {report && <>
          <p className={problems.length ? 'error' : 'ok'} role="status">{problems.length
            ? problems.length + ' of ' + report.rows.length + (problems.length === 1 ? ' lines has a problem. Correct it' : ' lines have a problem. Correct them') + ' in the table and check again.'
            : 'All ' + report.rows.length + ' lines are right.' + (report.new_departments.length ? ' New departments will be made: ' + report.new_departments.join(', ') + '.' : '')}</p>
          {problems.length > 0 && <div className="table-wrap"><table><thead><tr><th>Line</th><th>Person</th><th>Problem</th></tr></thead>
            <tbody>{problems.map(r => <tr key={r.line}><td>{r.line}</td><td>{r.full_name || r.employee_no || '—'}</td><td>{r.errors.join('. ')}</td></tr>)}</tbody></table></div>}
        </>}
        <div className="row-end">
          <button onClick={() => send(true)} disabled={act.busy || (!file && !csv.trim())}>{act.busy && !report ? 'Checking…' : 'Check the table'}</button>
          {report && !problems.length && <button className="primary" onClick={() => send(false)} disabled={act.busy}>{act.busy ? 'Adding…' : 'Add ' + report.rows.length + ' employees'}</button>}
        </div>
      </div>
    </Modal>
  );
}

// ---------- Ethiopian public holidays for a year ----------
export function EthiopianHolidays({ onDone }) {
  const thisYear = +todayISO().slice(0, 4);
  const [year, setYear] = useState(thisYear);
  const [result, setResult] = useState(null);
  const act = useAction();
  const add = () => act.run(async () => { setResult(await api('/holidays/preload', { method: 'POST', body: { year } })); onDone(); });
  return (
    <div className="card month-form">
      <strong>Ethiopian public holidays</strong>
      <p className="hint">Adds the holidays with a fixed date in the Ethiopian calendar, and Good Friday and Easter, for the year you choose.</p>
      <div className="inline"><select value={year} onChange={e => { setYear(+e.target.value); setResult(null); }} aria-label="Year">{[thisYear, thisYear + 1].map(y => <option key={y} value={y}>{y}</option>)}</select>
        <button onClick={add} disabled={act.busy}><Icon name="plus" />{act.busy ? 'Adding…' : 'Add the holidays for ' + year}</button></div>
      <ErrorNote>{act.error}</ErrorNote>
      {result && <p className="ok" role="status">{result.added.length ? result.added.length + ' holidays added.' : 'They were already in the list.'}{result.closed.length ? ' ' + result.closed.length + ' fall in a closed month and were left out.' : ''}</p>}
      {result && <p className="notice" style={{ marginBottom: 0 }}>Still to add by hand when the dates are announced: {result.announced.join(', ')}.</p>}
    </div>
  );
}
