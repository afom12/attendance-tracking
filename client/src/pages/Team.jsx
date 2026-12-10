import { useState } from 'react';
import { api, useLoad, usePrefs, Page, Chip, Modal, Avatar, Field, ErrorNote, Empty, useAction, todayISO, STATUS, Stat, Tabs, Icon, breakText } from '../lib.jsx';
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

// The problem a correction answers, shown at the top of the form.
const EXCEPTION = {
  missing_in: 'Missing check-in: there is a departure but no arrival for this day. Enter the verified check-in time.',
  missing_out: 'Missing check-out: the person arrived but no departure was recorded. Enter the verified check-out time.',
  missing_break_out: 'Missing break-out: a return from the break was punched, going out was not.',
  missing_break_in: 'Missing break-in: going out for the break was punched, the return was not.',
  missing_break: 'No break punches on a day the break should be punched.',
  conflicting_punches: 'Reader punches arrived that differ from the times set by hand.',
  unscheduled: 'Punches on a day off, a holiday or a leave day.', field: 'The check-in came from a phone away from the office.',
  long_day: 'An unusually long time between arrival and departure.', short_day: 'Little time worked on a full working day.',
  night_punch: 'A punch at night, outside working hours.',
};
const hhmmOf = ts => { if (!ts) return ''; const d = new Date(new Date(ts).getTime() + 3 * 36e5); return d.toISOString().slice(11, 16); };

// Correct one day: add or correct the arrival, the break and the departure. No reason is asked for; the audit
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
    <Modal title={record.full_name ? `Correct ${record.full_name}, ${fmtDate(record.date)}` : 'Add a day by hand'} onClose={onClose}>
      <form onSubmit={submit} className="form">
        {ex && <p className="notice">{ex}</p>}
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
          <option value="">Choose…</option><option value="absent">Absent</option>{record.flag !== 'missing_in' && <option value="present">Present</option>}<option value="leave">On leave</option><option value="holiday">Holiday</option></select></Field>}
        <p className="hint">Enter times you have verified (with the employee or their supervisor). The original punches stay as they are; the change, with the old and new times, who made it and when, is kept in the history.</p>
        <ErrorNote>{act.error}</ErrorNote>
        <div className="row-end"><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={act.busy}>{act.busy ? 'Saving…' : 'Save correction'}</button></div>
      </form>
    </Modal>
  );
}
