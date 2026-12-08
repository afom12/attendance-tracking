import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, useLoad, usePrefs, Page, Chip, Modal, Drawer, Avatar, Field, ErrorNote, Empty, useAction, todayISO, STATUS, Stat, Tabs, Icon, breakText, hours, minToHHMM } from '../lib.jsx';
import { Documents, PermissionApprovals, OvertimeApprovals, StandIn } from './Hr.jsx';

const CELL = { present: ['check', 'good'], extra: ['plus', 'good'], late: ['clock', 'warn'], half_day: ['clock', 'warn'], absent: ['x', 'bad'],
  leave: ['plane', 'away'], holiday: ['sun', 'away'], not_in: ['hourglass', 'wait'] };

// Seven days, one row per person: patterns (always late on Mondays, absent every Friday) jump out.
function WeekGrid() {
  const { fmtDate, fmtTime } = usePrefs();
  const [start, setStart] = useState(todayISO());
  const [data] = useLoad(`/attendance/week?start=${start}`);
  const [find, setFind] = useState('');
  const shift = n => { const d = new Date(Date.parse((data?.start || start) + 'T00:00:00Z') + n * 7 * 864e5); setStart(d.toISOString().slice(0, 10)); };
  const people = data?.people.filter(p => (p.full_name + (p.department || '')).toLowerCase().includes(find.toLowerCase()));
  const short = iso => fmtDate(iso).split(' ');
  return (<>
    <div className="filters">
      <button onClick={() => shift(-1)} aria-label="Previous week">‹</button>
      <strong className="week-label">{data && `${fmtDate(data.start)} – ${fmtDate(data.end)}`}</strong>
      <button onClick={() => shift(1)} disabled={data && data.end >= todayISO()} aria-label="Next week">›</button>
      <input type="search" className="push" placeholder="Find a person" value={find} onChange={e => setFind(e.target.value)} aria-label="Find a person" />
    </div>
    {people?.length ? <div className="table-wrap"><table className="week">
      <thead><tr><th>Person</th>{data.days.map(d => <th key={d} className={d === todayISO() ? 'today' : ''}><span>{short(d)[0]}</span><b>{short(d)[1]}</b></th>)}<th className="num">Hours</th></tr></thead>
      <tbody>{people.map(p => {
        const cells = data.days.map(d => p.cells[d]);
        const hrs = cells.reduce((n, c) => n + (c?.worked_min || 0), 0) / 60;
        const late = cells.filter(c => ['late', 'half_day'].includes(c?.status)).length, absent = cells.filter(c => c?.status === 'absent').length;
        return <tr key={p.id}>
          <td><div className="who-cell"><Avatar name={p.full_name} /><div><strong>{p.full_name}</strong><small>{p.department}</small></div></div></td>
          {cells.map((c, i) => { const [ic, tone] = CELL[c?.status] || []; return <td key={i} className="cell">
            {c ? <div className={'day ' + tone + (c.flag ? ' flag' : '')} title={`${fmtDate(data.days[i])}: ${STATUS[c.status] || c.status}${c.check_in ? `, ${fmtTime(c.check_in)}${c.check_out ? `–${fmtTime(c.check_out)}` : ''}` : ''}${c.late_min ? `, ${c.late_min} min late` : ''}`}>
              <Icon name={ic} /><span>{c.worked_min ? (c.worked_min / 60).toFixed(1) + 'h' : STATUS[c.status]}</span></div>
              : <div className="day off">–</div>}</td>; })}
          <td className="num"><b>{hrs.toFixed(1)}h</b>{(late > 0 || absent > 0) && <div className="mini-tags">{late > 0 && <span className="tag warn">{late} late</span>}{absent > 0 && <span className="tag bad">{absent} absent</span>}</div>}</td>
        </tr>; })}</tbody>
    </table></div> : data && <Empty>Nobody to show for this week.</Empty>}
  </>);
}

export function TeamToday() {
  const [view, setView] = useState('Today');
  return view === 'This week'
    ? <Page wide title="This week" hint="Every person, every day. Hover a day for the times." actions={<Tabs tabs={['Today', 'This week']} value={view} onChange={setView} />}><WeekGrid /></Page>
    : <DayView tabs={<Tabs tabs={['Today', 'This week']} value={view} onChange={setView} />} />;
}

function DayView({ tabs }) {
  const { t, fmtDate, fmtTime } = usePrefs();
  const [date, setDate] = useState(todayISO());
  const [rows] = useLoad(`/attendance/today?date=${date}`);
  const [only, setOnly] = useState('');
  const count = s => rows?.filter(r => r.status === s).length || 0;
  const groups = ['present', 'late', 'half_day', 'not_in', 'absent', 'leave'].filter(s => count(s));
  // The tiles filter by group: 'in' covers everyone who arrived, 'late' includes half days.
  const GROUP = { in: ['present', 'late', 'half_day', 'extra'], late: ['late', 'half_day'] };
  const shown = rows?.filter(r => only ? (GROUP[only] || [only]).includes(r.status) : r.status !== 'off');
  const scheduled = rows?.filter(r => r.status !== 'off').length || 0;
  const inNow = count('present') + count('late') + count('half_day') + count('extra');
  const pick = s => setOnly(only === s ? '' : s);
  return (
    <Page wide title={date === todayISO() ? t('Team today') : fmtDate(date)} hint={date === todayISO() ? `${fmtDate(date)} · ${inNow} of ${scheduled} in` : undefined}
      actions={<>{tabs}<input type="date" value={date} max={todayISO()} onChange={e => e.target.value && setDate(e.target.value)} aria-label="Date" /></>}>
      {rows && scheduled > 0 && <div className="stats" style={{ marginTop: 0, marginBottom: '1.25rem' }}>
        <Stat label="In" value={inNow} unit={`/ ${scheduled}`} sub={scheduled ? `${Math.round(inNow / scheduled * 100)}% attendance` : ''} icon="check" tone="green" on={only === 'in'} onClick={() => pick('in')} />
        <Stat label="Late" value={count('late') + count('half_day')} sub="Arrived after the grace period" icon="clock" tone="gold" on={only === 'late'} onClick={() => pick('late')} />
        <Stat label="Not in yet" value={count('not_in')} sub={count('absent') ? `${count('absent')} absent` : 'No absences'} icon="hourglass" tone={count('absent') ? 'red' : ''} on={only === 'not_in'} onClick={() => pick('not_in')} />
        <Stat label="On leave" value={count('leave')} sub="Approved leave" icon="plane" tone="blue" on={only === 'leave'} onClick={() => pick('leave')} />
      </div>}
      {groups.length > 0 && <div className="filters">
        <button className={only ? '' : 'on'} onClick={() => setOnly('')}>Everyone</button>
        {groups.map(s => <button key={s} className={only === s ? 'on' : ''} onClick={() => setOnly(s)}>{t(STATUS[s])} <span className="n">{count(s)}</span></button>)}
      </div>}
      {shown?.length ? (
        <ul className="list">
          {shown.map(r => (
            <li key={r.employee_id}><Avatar name={r.full_name} />
              <div className="grow"><strong>{r.full_name}</strong><small>{[r.department, breakText(r, fmtTime)].filter(Boolean).join(' · ')}</small></div>
              <div className="side">{r.check_in ? <span className="time">{fmtTime(r.check_in)}{r.check_out && ` to ${fmtTime(r.check_out)}`}</span> : r.check_out && <span className="time">left {fmtTime(r.check_out)}</span>}<Chip status={r.status} /></div>
            </li>))}
        </ul>
      ) : rows && <Empty>Nobody is scheduled to work on this day.</Empty>}
    </Page>
  );
}

// Approve with one click; rejecting asks for a short reason the employee will see.
// `before` runs when Approve is pressed: it returns extra fields to send, or null to stop.
function Decision({ path, id, onDone, before }) {
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const act = useAction();
  const send = approve => { const extra = approve && before ? before() : {}; if (extra) act.run(async () => { await api(`${path}/${id}/decide`, { method: 'POST', body: { approve, note, ...extra } }); onDone(); }); };
  if (rejecting) return (
    <form className="inline" onSubmit={e => { e.preventDefault(); send(false); }}>
      <input autoFocus placeholder="Reason for the employee" value={note} onChange={e => setNote(e.target.value)} required />
      <button className="danger" disabled={act.busy}>Reject</button><button type="button" className="quiet" onClick={() => setRejecting(false)}>Back</button>
      <ErrorNote>{act.error}</ErrorNote>
    </form>
  );
  return <><button onClick={() => setRejecting(true)}>Reject</button><button className="primary" onClick={() => send(true)} disabled={act.busy}>Approve</button><ErrorNote>{act.error}</ErrorNote></>;
}

export function Approvals({ user, onDone }) {
  const { t, fmtDate } = usePrefs();
  const [leave, loadLeave] = useLoad('/leave/requests?scope=pending');
  const [corr, loadCorr] = useLoad('/corrections?scope=pending');
  const [perms, loadPerms] = useLoad('/permissions?scope=pending');
  const [over, loadOver] = useLoad('/overtime?scope=pending');
  const [docs, setDocs] = useState(null);
  const after = load => () => { load(); onDone?.(); };
  const reloadLeave = after(loadLeave), reloadCorr = after(loadCorr);
  const isHr = ['hr', 'admin'].includes(user?.role);
  // Leave that needs a document and has none: HR may approve after seeing the paper, and says so.
  const waive = r => () => {
    if (!r.requires_attachment || r.documents > 0 || !isHr) return {};
    const why = window.prompt(`${r.leave_type} leave needs a document and none is attached. If you have seen the paper yourself, write that here to approve.`);
    return why?.trim() ? { document_waived: why.trim() } : null;
  };
  const nothing = leave && corr && perms && over && !leave.length && !corr.length && !perms.length && !over.length;
  return (
    <Page title={t('Approvals')} hint="Requests that are yours to decide. Nobody decides their own.">
      {nothing && <Empty>Nothing is waiting for you.</Empty>}
      {leave?.length > 0 && <>
        <h2 style={{ marginTop: 0 }}>Leave</h2>
        <ul className="list">{leave.map(r => (
          <li key={r.id} className="wrap"><Avatar name={r.full_name} />
            <div className="grow"><strong>{r.full_name} asks for {r.half ? 'half a day' : `${r.days} ${r.days === 1 ? 'day' : 'days'}`} of {r.leave_type.toLowerCase()} leave</strong>
              <small>{fmtDate(r.start_date)}{r.half ? `, the ${r.half === 'am' ? 'morning' : 'afternoon'} only` : ''}{r.end_date !== r.start_date && ` to ${fmtDate(r.end_date)}`}{r.reason && `. ${r.reason}`}</small>
              <span className="tags">
                {r.balance && <span className={'tag ' + (r.balance.left_after < 0 ? 'bad' : 'good')}>{r.balance.left_after < 0 ? 'Not enough balance' : `${r.balance.left_after} of ${r.balance.entitled} days left after this`}</span>}
                {r.also_away?.length > 0 && <span className="tag warn" title={r.also_away.join(', ')}>Also away then: {r.also_away.slice(0, 2).join(', ')}{r.also_away.length > 2 && ` +${r.also_away.length - 2}`}</span>}
                {r.waiting_days >= 2 && <span className="tag warn">Waiting {r.waiting_days} days</span>}
                {r.documents > 0 && <button className={'tag good as-button'} onClick={() => setDocs(docs === r.id ? null : r.id)} aria-expanded={docs === r.id}>{r.documents} document{r.documents === 1 ? '' : 's'} attached</button>}
                {r.requires_attachment && !r.documents && <span className="tag bad">Document not attached yet</span>}
              </span></div>
            <div className="side"><Decision path="/leave/requests" id={r.id} onDone={reloadLeave} before={waive(r)} /></div>
            {docs === r.id && <div className="below"><Documents request={r} /></div>}
          </li>))}</ul>
      </>}
      {corr?.length > 0 && <>
        <h2>Attendance corrections</h2>
        <ul className="list">{corr.map(c => (
          <li key={c.id}><Avatar name={c.full_name} />
            <div className="grow"><strong>{c.full_name} says {[c.requested_in && `arrival was ${c.requested_in}`, c.requested_out && `departure was ${c.requested_out}`].filter(Boolean).join(' and ')}</strong>
              <small>{fmtDate(c.date)}. {c.reason}</small></div>
            <div className="side"><Decision path="/corrections" id={c.id} onDone={reloadCorr} /></div>
          </li>))}</ul>
      </>}
      <PermissionApprovals rows={perms} Decision={Decision} onDone={after(loadPerms)} />
      <OvertimeApprovals rows={over} onDone={after(loadOver)} />
      {user && <StandIn user={user} />}
    </Page>
  );
}

const PROBLEM = { missing_out: 'did not record a departure', missing_in: 'did not record an arrival', unscheduled: 'came in on a day off', field: 'recorded time outside the office' };
// The exception in HR's words: what it is, what is missing or wrong, and what was expected instead.
const EXCEPTION = {
  missing_in: { type: 'Missing check-in', what: 'There is a departure but no arrival for this day.', expected: s => `A check-in at the start of the working day${s ? ` (${minToHHMM(s.start_min)})` : ''}.` },
  missing_out: { type: 'Missing check-out', what: 'The person arrived but no departure was recorded.', expected: s => `A check-out at the end of the working day${s ? ` (${minToHHMM(s.end_min)})` : ''}.` },
  unscheduled: { type: 'Worked on a non-working day', what: 'Punches on a day off, a holiday or a leave day.', expected: () => 'No work expected on this day. Accept it if the work was agreed.' },
  field: { type: 'Checked in outside the office', what: 'The check-in came from a phone away from the office.', expected: () => 'A check-in at the office, or field work that was agreed.' },
};
const EXC_STATUS = { pending: 'Pending', under_review: 'Under review', resolved: 'Resolved' };
const SOURCE = s => !s ? '' : s === 'device' ? 'Fingerprint reader' : s.startsWith('phone') ? 'Phone' : s === 'import' ? 'Imported' : s;
const hhmmOf = ts => { if (!ts) return ''; const d = new Date(new Date(ts).getTime() + 3 * 36e5); return d.toISOString().slice(11, 16); };
const schedText = s => s ? `${minToHHMM(s.start_min)}–${minToHHMM(s.end_min)}${s.break_start != null ? `, break ${minToHHMM(s.break_start)}–${minToHHMM(s.break_end)}` : ''}` : 'Not a working day';

// Fix one day: add or correct the arrival, the break and the departure. No reason is asked for; the audit
// log keeps the old and new values, who changed them and when. The original punches are never changed.
export function FixRecord({ record, employees, onClose, onDone }) {
  const { fmtDate } = usePrefs();
  const orig = { check_in: hhmmOf(record.check_in), break_out: hhmmOf(record.break_out), break_in: hhmmOf(record.break_in), check_out: hhmmOf(record.check_out) };
  const [f, setF] = useState({ employee_id: record.employee_id || '', date: record.date || todayISO(), ...orig, status: '' });
  const act = useAction();
  const set = k => e => setF({ ...f, [k]: e.target.value });
  const submit = e => {
    e.preventDefault();
    // Breaks are sent only when HR changed them; otherwise the breaks punched between the two times are used.
    const body = { employee_id: f.employee_id, date: f.date, check_in: f.check_in, check_out: f.check_out, status: f.status };
    if (f.break_out !== orig.break_out || f.break_in !== orig.break_in) Object.assign(body, { break_out: f.break_out, break_in: f.break_in });
    act.run(async () => { await api('/attendance', { method: 'POST', body }); onDone(); });
  };
  const ex = EXCEPTION[record.flag];
  const was = k => record.id ? <small className="was">Recorded: {orig[k] || 'none'}</small> : null;
  return (
    <Modal title={record.full_name ? `Fix ${record.full_name}, ${fmtDate(record.date)}` : 'Add a day by hand'} onClose={onClose}>
      <form onSubmit={submit} className="form">
        {ex && <p className="notice">{ex.type}. {ex.what}</p>}
        {employees && <>
          <Field label="Employee"><select value={f.employee_id} onChange={set('employee_id')} required>
            <option value="">Choose…</option>{employees.map(e => <option key={e.id} value={e.id}>{e.full_name}</option>)}</select></Field>
          <Field label="Date"><input type="date" max={todayISO()} value={f.date} onChange={set('date')} required /></Field>
        </>}
        <div className="two">
          <Field label="Check-in"><input type="time" value={f.check_in} onChange={set('check_in')} autoFocus={record.flag === 'missing_in'} />{was('check_in')}</Field>
          <Field label="Check-out"><input type="time" value={f.check_out} onChange={set('check_out')} autoFocus={record.flag === 'missing_out'} />{was('check_out')}</Field>
          <Field label="Break-out (optional)"><input type="time" value={f.break_out} onChange={set('break_out')} />{was('break_out')}</Field>
          <Field label="Break-in (optional)"><input type="time" value={f.break_in} onChange={set('break_in')} />{was('break_in')}</Field>
        </div>
        {!f.check_in && <Field label="No times? Mark the day as"><select value={f.status} onChange={set('status')} required>
          <option value="">Choose…</option><option value="absent">Absent</option><option value="present">Present</option><option value="leave">On leave</option><option value="holiday">Holiday</option></select></Field>}
        <p className="hint">The original punches stay as they are. The change, with the old and new times, is kept in the history.</p>
        <ErrorNote>{act.error}</ErrorNote>
        <div className="row-end"><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={act.busy}>{act.busy ? 'Saving…' : 'Save correction'}</button></div>
      </form>
    </Modal>
  );
}

// Everything about one exception, so HR can judge it before fixing it.
function ExceptionDetails({ id, onClose, onFix, onChanged }) {
  const { fmtDate, fmtTime, fmtStamp } = usePrefs();
  const [d, reload, error] = useLoad(`/attendance/${id}/details`);
  const act = useAction();
  if (!d) return <Drawer title="Exception" onClose={onClose}>{error ? <ErrorNote>{error}</ErrorNote> : <p className="muted">Loading…</p>}</Drawer>;
  const r = d.record, flag = r.flag || r.resolved_flag, ex = EXCEPTION[flag], t = ts => ts ? fmtTime(ts) : '—';
  const review = on => act.run(async () => { await api(`/attendance/${r.id}/review`, { method: 'POST', body: { on } }); reload(); onChanged(); });
  const accept = () => act.run(async () => { await api(`/attendance/${r.id}/accept`, { method: 'POST', body: {} }); reload(); onChanged(); });
  const sources = [...new Set(d.punches.map(p => p.device ? `${SOURCE(p.source)} (${p.device})` : SOURCE(p.source)))];
  return (
    <Drawer title={r.full_name} subtitle={`${fmtDate(r.date)} · ${ex?.type || 'Attendance record'}`} avatar={r.full_name} onClose={onClose}>
      <p><span className={'exc-badge exc-' + r.exception_status}>{EXC_STATUS[r.exception_status] || 'No exception'}</span>
        {r.exception_status === 'under_review' && r.review_by_name && <small className="muted"> by {r.review_by_name}</small>}
        {r.exception_status === 'resolved' && <small className="muted"> by {r.resolved_by_name || 'HR'}, {fmtStamp(r.resolved_at)}</small>}</p>
      {r.flag && <div className="actions detail-actions">
        <button className="primary" onClick={() => onFix(r)}>Fix</button>
        {!['missing_in', 'missing_out'].includes(r.flag) && <button onClick={accept} disabled={act.busy}>Accept as it is</button>}
        {r.exception_status === 'under_review'
          ? <button onClick={() => review(false)} disabled={act.busy}>Back to pending</button>
          : <button onClick={() => review(true)} disabled={act.busy}>Mark under review</button>}
      </div>}
      <ErrorNote>{act.error}</ErrorNote>

      <h3 className="sub">Employee</h3>
      <dl className="facts">
        <dt>Full name</dt><dd>{r.full_name}</dd><dt>Employee ID</dt><dd>{r.employee_no}</dd>
        <dt>Department</dt><dd>{r.department || '—'}</dd><dt>Position</dt><dd>{r.job_title || '—'}</dd>
      </dl>

      <h3 className="sub">Attendance</h3>
      <dl className="facts">
        <dt>Date</dt><dd>{fmtDate(r.date)}</dd>
        <dt>Scheduled hours</dt><dd>{schedText(d.schedule)}{d.holiday ? ' (public holiday)' : ''}{d.leave ? ` (${d.leave === 'full' ? 'on leave' : 'half-day leave'})` : ''}</dd>
        <dt>Check-in</dt><dd>{t(r.check_in)}</dd><dt>Break-out</dt><dd>{t(r.break_out)}</dd>
        <dt>Break-in</dt><dd>{t(r.break_in)}</dd><dt>Check-out</dt><dd>{t(r.check_out)}</dd>
        <dt>Hours worked</dt><dd>{r.worked_min ? `${hours(r.worked_min)} h` : '—'}</dd>
        <dt>Break</dt><dd>{r.break_out && r.break_in ? `${r.break_min} min${r.long_break_min ? ` (${r.long_break_min} min over)` : ''}` : r.break_out ? 'Went out, no return punched' : '—'}</dd>
        <dt>Status</dt><dd><Chip status={r.status} />{r.late_min > 0 && <small className="muted"> {r.late_min} min late</small>}</dd>
        <dt>Punch source</dt><dd>{sources.join(', ') || (r.manual ? 'Entered by HR' : '—')}</dd>
      </dl>

      <h3 className="sub">Exception</h3>
      {ex ? <dl className="facts">
        <dt>Type</dt><dd>{ex.type}</dd>
        <dt>What is wrong</dt><dd>{ex.what}</dd>
        <dt>Expected</dt><dd>{ex.expected(d.schedule)}</dd>
        <dt>Corrected</dt><dd>{r.manual ? 'Yes' : 'Not yet'}</dd>
      </dl> : <p className="muted">This day has no exception.</p>}

      <h3 className="sub">Punches recorded</h3>
      {d.punches.length ? <ul className="punch-list">{d.punches.map((p, i) => <li key={i}><strong>{fmtTime(p.punched_at)}</strong> <span className="muted">{SOURCE(p.source)}{p.device ? ` · ${p.device}` : ''}{p.note ? ` · ${p.note}` : ''}</span></li>)}</ul>
        : <p className="muted">No punches on this day.</p>}

      {d.requests.length > 0 && <>
        <h3 className="sub">Correction requests</h3>
        <ul className="punch-list">{d.requests.map(c => <li key={c.id}><strong>{c.requested_in || '—'} to {c.requested_out || '—'}</strong> <Chip status={c.status} /><small className="muted"> “{c.reason}”{c.decided_by_name ? ` · decided by ${c.decided_by_name}` : ''}</small></li>)}</ul>
      </>}

      <h3 className="sub">Change history</h3>
      {d.history.length ? <ul className="history">{d.history.map(h => (
        <li key={h.id}><strong>{h.correction || ACTION[h.action] || h.action}</strong>
          <small className="muted">{h.by || 'System'} · {fmtStamp(h.at)}</small>
          {h.before && h.after && ['check_in', 'break_out', 'break_in', 'check_out'].some(k => h.before[k] !== h.after[k]) &&
            <small>{['check_in', 'break_out', 'break_in', 'check_out'].filter(k => h.before[k] !== h.after[k]).map(k => `${LABEL[k]} ${t(h.before[k])} → ${t(h.after[k])}`).join(' · ')}</small>}
        </li>))}</ul> : <p className="muted">No changes yet. The record is as the system worked it out from the punches.</p>}
    </Drawer>
  );
}
const ACTION = { 'manual-edit': 'Corrected by HR', accept: 'Accepted as recorded', 'bulk-fix': 'Working-day time used', review: 'Marked under review', 'review-cleared': 'Put back to pending', 'correction-approved': 'Correction request approved' };
const LABEL = { check_in: 'Check-in', break_out: 'Break-out', break_in: 'Break-in', check_out: 'Check-out' };

export function Exceptions() {
  const { t, fmtDate, fmtTime, fmtStamp } = usePrefs();
  const [tab, setTab] = useState('pending');
  const [open, reloadOpen, error] = useLoad('/attendance/exceptions');
  const [resolved, reloadResolved] = useLoad('/attendance/exceptions?state=resolved');
  const reload = () => { reloadOpen(); reloadResolved(); };
  // Opened from the dashboard with ?flag=missing_in, missing_out or other: show only those days.
  const [params, setParams] = useSearchParams();
  const only = params.get('flag');
  const inTab = tab === 'resolved' ? resolved : open?.filter(r => r.exception_status === tab);
  const rows = inTab && (only ? inTab.filter(r => only === 'other' ? !['missing_in', 'missing_out'].includes(r.flag || r.resolved_flag) : (r.flag || r.resolved_flag) === only) : inTab);
  const [unknown] = useLoad('/punches/unknown');
  const [employees] = useLoad('/employees');
  const [fix, setFix] = useState(null);
  const [details, setDetails] = useState(null);
  const [chosen, setChosen] = useState([]);
  const [outcome, setOutcome] = useState(null);
  const act = useAction();
  const accept = r => act.run(async () => { await api(`/attendance/${r.id}/accept`, { method: 'POST', body: {} }); reload(); });
  const toggle = id => setChosen(chosen.includes(id) ? chosen.filter(x => x !== id) : [...chosen, id]);
  const picked = rows?.filter(r => chosen.includes(r.id)) || [];
  const canBulk = tab !== 'resolved' && rows?.length > 1;
  // One step for many days. Each day succeeds or fails by itself; the ones that could not change stay chosen.
  const bulk = action => act.run(async () => {
    const res = await api('/attendance/exceptions/bulk', { method: 'POST', body: { ids: picked.map(r => r.id), action } });
    const failed = res.results.filter(x => !x.ok);
    setOutcome({ done: res.done, failed: failed.map(x => ({ ...x, row: rows.find(r => r.id === x.id) })) });
    setChosen(failed.map(x => x.id)); reload();
  });
  const count = k => k === 'resolved' ? resolved?.length ?? 0 : open?.filter(r => r.exception_status === k).length ?? 0;
  const TABS = [['pending', 'Pending'], ['under_review', 'Under review'], ['resolved', 'Resolved']];
  return (
    <Page title={t('Exceptions')} hint="Days that need a decision. Click a day to see everything about it, then Fix it. Fixed days move to Resolved."
      actions={<button onClick={() => setFix({})}>Add a day by hand</button>}>
      <div className="tabs" role="tablist">{TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => { setTab(k); setChosen([]); setOutcome(null); }}>{l} <span className="n">{count(k)}</span></button>)}</div>
      <ErrorNote>{error || act.error}</ErrorNote>
      {only && <p className="notice" role="status">Showing only: {only === 'other' ? 'other days to check' : PROBLEM[only]} ({rows?.length ?? 0} of {inTab?.length ?? 0}). <button className="link" onClick={() => setParams({})}>Show all</button></p>}
      {canBulk && <div className="bulk-bar">
        <label className="check"><input type="checkbox" checked={picked.length === rows.length} onChange={e => setChosen(e.target.checked ? rows.map(r => r.id) : [])} /> {picked.length ? `${picked.length} chosen` : 'Choose all'}</label>
        {picked.length > 0 && <>
          <button onClick={() => bulk('accept')} disabled={act.busy}>Accept as they are</button>
          <button onClick={() => bulk('scheduled_out')} disabled={act.busy} title="For a missing departure, the end of the working day is used; for a missing arrival, the start of the working day. The recorded punch is kept.">Use the working-day time</button>
        </>}
      </div>}
      {outcome && <p className={outcome.failed.length ? 'notice' : 'ok'} role="status">{outcome.done} day{outcome.done === 1 ? '' : 's'} settled.{outcome.failed.length > 0 && ` ${outcome.failed.length} could not be changed this way and are still chosen: ${outcome.failed.slice(0, 3).map(x => `${x.row?.full_name || 'a day'} (${x.error})`).join('; ')}${outcome.failed.length > 3 ? '…' : ''}`}</p>}
      {rows?.length ? (
        <ul className="list">
          {rows.map(r => { const flag = r.flag || r.resolved_flag; return (
            <li key={r.id} className="clickable" onClick={() => setDetails(r.id)}>
              {canBulk && <input type="checkbox" checked={chosen.includes(r.id)} onClick={e => e.stopPropagation()} onChange={() => toggle(r.id)} aria-label={`Choose ${r.full_name}, ${r.date}`} />}<Avatar name={r.full_name} />
              <div className="grow"><strong>{r.full_name} {PROBLEM[flag] || flag}</strong>
                <small>{fmtDate(r.date)}, {r.check_in ? fmtTime(r.check_in) : 'no arrival'}{r.check_out ? ` to ${fmtTime(r.check_out)}` : ''}{r.department ? ` · ${r.department}` : ''}
                  {tab === 'under_review' && r.review_by_name ? ` · looked at by ${r.review_by_name}` : ''}
                  {tab === 'resolved' ? ` · resolved by ${r.resolved_by_name || 'HR'}, ${fmtStamp(r.resolved_at)}` : ''}</small></div>
              <div className="side" onClick={e => e.stopPropagation()}>
                <button onClick={() => setDetails(r.id)}>View details</button>
                {tab !== 'resolved' && !['missing_out', 'missing_in'].includes(r.flag) && <button onClick={() => accept(r)}>Accept as it is</button>}
                {tab !== 'resolved' && <button className="primary" onClick={() => setFix(r)}>Fix</button>}
              </div>
            </li>); })}
        </ul>
      ) : rows && <Empty>{tab === 'pending' ? 'All clear. Every recent day is complete.' : tab === 'under_review' ? 'Nothing is marked as under review.' : 'No exceptions resolved in the last 60 days.'}</Empty>}

      {unknown?.length > 0 && <>
        <h2>Fingerprints with no owner</h2>
        <p className="hint" style={{ marginBottom: '1rem' }}>Someone used the reader with these numbers, but no employee has them. Open the employee and enter the number as their fingerprint ID.</p>
        <ul className="list">{unknown.map(u => <li key={u.fingerprint_id}><div className="grow"><strong>Fingerprint ID {u.fingerprint_id}</strong><small>Used {u.punches} {u.punches === 1 ? 'time' : 'times'}, last on {fmtStamp(u.last_seen)}</small></div></li>)}</ul>
      </>}
      {details && !fix && <ExceptionDetails id={details} onClose={() => setDetails(null)} onFix={r => setFix(r)} onChanged={reload} />}
      {fix && <FixRecord record={fix} employees={fix.id ? null : employees} onClose={() => setFix(null)} onDone={() => { setFix(null); reload(); }} />}
    </Page>
  );
}
