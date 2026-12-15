import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useLoad, usePrefs, Page, Modal, Avatar, Field, ErrorNote, Empty, useAction, todayISO, Tabs, Icon, FLAG_TEXT, hours, minOf, nowMin, onBreak } from '../lib.jsx';
import { LOOK, vis, StatusChip, ReaderBanner } from '../status.jsx';
import { Documents, PermissionApprovals, OvertimeApprovals, StandIn } from './Hr.jsx';

// ---------- Daily attendance: HR's register of one day, and the week as coloured squares ----------
// The Dashboard is the charts; this page is the detailed record: every person's four times, what each status
// means, and the Fix button. Supervisors see their own departments (the server limits the rows).

const SOURCE = { device: 'Fingerprint', phone: 'Phone, in the office', 'phone-field': 'Phone, outside', import: 'Imported' };
// A punch that is missing on a finished day: shown in the column where the time should be.
const MISSING = { missing_in: ['check_in', 'No check-in'], missing_out: ['check_out', 'No check-out'],
  missing_break_out: ['break_out', 'No break-out'], missing_break_in: ['break_in', 'No break-in'] };
const ARRIVED = ['present', 'late', 'half_day', 'extra'];
// Order for "sort by status": the ones that need a look first.
const STATUS_ORDER = ['absent', 'no_data', 'not_in', 'late', 'half_day', 'break', 'present', 'extra', 'leave', 'holiday', 'off'];
const LEGEND = [
  ['present', 'Came in on time'], ['late', 'Came in after the grace time'], ['half_day', 'Came in very late: counts as half a day'],
  ['break', 'Out on the break now'], ['not_in', 'Expected today, no punch so far'], ['absent', 'Working day over, no punch, no leave'],
  ['leave', 'Approved leave'], ['holiday', 'Public holiday'], ['no_data', 'The reader has not sent its punches yet'], ['off', 'Not a working day for this person'],
];

// The departments a person may pick: everything for HR and management, their own for a supervisor.
function useDepartments(user) {
  const [setup] = useLoad('/setup');
  return (setup?.departments || []).filter(d => user?.role !== 'supervisor' || d.supervisor_id === user.id);
}
export function DeptSelect({ user, value, onChange }) {
  const depts = useDepartments(user);
  if (depts.length < 2 && user?.role === 'supervisor') return null;
  return <select value={value} onChange={e => onChange(e.target.value)} aria-label="Department">
    <option value="">All departments</option>{depts.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select>;
}
const match = (s, ...fields) => !s || fields.some(f => String(f ?? '').toLowerCase().includes(s));

// Seven days, one row per person, in the Dashboard's coloured squares: patterns (late every Monday) jump out.
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function WeekGrid({ user, dept, setDept }) {
  const { fmtDate, fmtTime } = usePrefs();
  const [start, setStart] = useState(todayISO());
  const [data] = useLoad(`/attendance/week?start=${start}&department_id=${dept}`);
  const [find, setFind] = useState('');
  const shift = n => { const d = new Date(Date.parse((data?.start || start) + 'T00:00:00Z') + n * 7 * 864e5); setStart(d.toISOString().slice(0, 10)); };
  const s = find.trim().toLowerCase();
  const people = data?.people.filter(p => match(s, p.full_name, p.employee_no, p.department));
  const tip = (p, date, c) => {
    if (!c) return `${p.full_name} · ${fmtDate(date)} · Nothing recorded`;
    const parts = [c.check_in && `in ${fmtTime(c.check_in)}`, c.break_out && `break ${fmtTime(c.break_out)}–${c.break_in ? fmtTime(c.break_in) : '?'}`, c.check_out && `out ${fmtTime(c.check_out)}`].filter(Boolean);
    return [`${p.full_name} · ${fmtDate(date)} · ${LOOK[c.status]?.label || c.status}${c.late_min ? ` (${c.late_min} min late)` : ''}`, parts.join(', '),
      c.worked_min ? `${hours(c.worked_min)} h worked` : '', c.flag ? FLAG_TEXT[c.flag] || '' : '', c.manual ? 'Set by HR' : ''].filter(Boolean).join(' · ');
  };
  return (<>
    <div className="reg-tools">
      <div className="week-nav">
        <button className="quiet" onClick={() => shift(-1)} aria-label="Previous week">‹</button>
        <strong className="week-label">{data && `${fmtDate(data.start)} – ${fmtDate(data.end)}`}</strong>
        <button className="quiet" onClick={() => shift(1)} disabled={data && data.end >= todayISO()} aria-label="Next week">›</button>
      </div>
      <DeptSelect user={user} value={dept} onChange={setDept} />
      <input type="search" placeholder="Find a name, ID or department" value={find} onChange={e => setFind(e.target.value)} aria-label="Find a person" />
    </div>
    <section className="panel">
      <div className="legend board-legend reg-legend">{['present', 'late', 'half_day', 'absent', 'leave', 'holiday', 'no_data', 'off'].map(k =>
        <span key={k}><i className={'sq-key s-' + k}>{LOOK[k].mark}</i>{LOOK[k].label}</span>)}
        <span><i className="sq-key s-present flagged">✓</i>Needs fixing</span></div>
      {people?.length ? <div className="board-wrap"><table className="board">
        <thead><tr><th className="who-col">Employee</th>{data.days.map(d => { const wd = new Date(d + 'T00:00:00Z').getUTCDay(); return <th key={d} className={(d === todayISO() ? 'today ' : '') + (wd === 0 ? 'sun' : '')} title={fmtDate(d)}><span>{WD[wd]}</span><b>{+d.slice(8)}</b></th>; })}
          <th className="num">Hours</th><th className="num">Late</th><th className="num">Absent</th></tr></thead>
        <tbody>{people.map(p => {
          const cells = data.days.map(d => p.cells[d]);
          const worked = cells.reduce((n, c) => n + (c?.worked_min || 0), 0);
          const late = cells.filter(c => ['late', 'half_day'].includes(c?.status)).length, absent = cells.filter(c => c?.status === 'absent').length;
          return <tr key={p.id}>
            <td className="who-col"><Link className="who" to={`/people/${p.id}`}><Avatar name={p.full_name} /><div><strong>{p.full_name}</strong><small>{[p.employee_no, p.department].filter(Boolean).join(' · ')}</small></div></Link></td>
            {cells.map((c, i) => { const d = data.days[i], k = c ? vis(c, d === todayISO()) : 'off'; return <td key={d} className={d === todayISO() ? 'today' : ''}>
              <Link to={`/people/${p.id}`} className={'sq s-' + k + (c?.flag ? ' flagged' : '')} title={tip(p, d, c)} aria-label={tip(p, d, c)}>{LOOK[k]?.mark ?? ''}</Link></td>; })}
            <td className="num">{worked ? <><b>{hours(worked)}</b> h</> : <span className="soft">–</span>}</td>
            <td className="num">{late ? <b className="late-n">{late}</b> : <span className="soft">–</span>}</td>
            <td className="num">{absent ? <b className="absent-n">{absent}</b> : <span className="soft">–</span>}</td>
          </tr>; })}</tbody>
      </table></div> : data && <Empty>Nobody to show for this week.</Empty>}
      <p className="hint board-note">Point at a square to see the times. A dot in the corner means the day is incomplete and needs fixing.</p>
    </section>
  </>);
}

export function TeamToday({ user }) {
  const [view, setView] = useState('Day');
  const [dept, setDept] = useState('');
  const tabs = <Tabs tabs={['Day', 'This week']} value={view} onChange={setView} />;
  return view === 'This week'
    ? <Page wide title="Daily attendance" hint="Every employee, every day of the week. Point at a day for the times." actions={tabs}><WeekGrid user={user} dept={dept} setDept={setDept} /></Page>
    : <DayView user={user} tabs={tabs} dept={dept} setDept={setDept} />;
}

// One summary card: its number, one plain sentence, and a click that filters the list to those people.
function Card({ k, n, label, sub, tone, icon, on, onPick }) {
  return <button className={'stat kpi reg-card' + (on ? ' on' : '')} style={{ '--tone': tone }} onClick={() => onPick(k)} aria-pressed={on}>
    <span className="top">{label}<span className="ic"><Icon name={icon} /></span></span>
    <span className="value">{n}</span><span className="sub">{sub}</span>
  </button>;
}

function DayView({ user, tabs, dept, setDept }) {
  const { fmtDate, fmtTime, clock } = usePrefs();
  const [date, setDate] = useState(todayISO());
  const [d, reload, error] = useLoad(`/attendance/day?date=${date}&department_id=${dept}`);
  const [only, setOnly] = useState('');
  const [find, setFind] = useState('');
  const [sort, setSort] = useState(['name', 1]);
  const [fix, setFix] = useState(null);
  const [help, setHelp] = useState(false);
  useEffect(() => setOnly(''), [date, dept]);
  const isToday = date === todayISO(), canFix = ['hr', 'admin'].includes(user?.role);
  const rows = d?.rows || [];
  const lateAfter = d?.shift ? d.shift.start_min + d.grace_min : null;

  const CARDS = [
    ['in', 'In', r => ARRIVED.includes(r.status), 'check', 'var(--s-present)', isToday ? 'Arrived today' : 'Came to work that day'],
    ['on_time', 'On time', r => ['present', 'extra'].includes(r.status), 'check', 'var(--s-present)', lateAfter != null ? `Came in by ${clock(lateAfter)}` : 'Came in on time'],
    ['late', 'Late', r => ['late', 'half_day'].includes(r.status), 'clock', 'var(--s-late)',
      lateAfter != null ? `Came in after ${clock(lateAfter)} (shift start ${clock(d.shift.start_min)} + ${d.grace_min} min grace)` : 'Came in after the grace time'],
    ['break', 'On break', r => isToday && onBreak(r), 'hourglass', 'var(--s-break)', 'Out on the break now, not back yet'],
    ['not_in', 'Not in yet', r => r.status === 'not_in', 'hourglass', 'var(--s-none)', 'Expected today, no punch so far'],
    ['absent', 'Absent', r => r.status === 'absent', 'alert', 'var(--s-absent)', 'Working day over: no punch and no leave'],
    ['leave', 'On leave', r => r.status === 'leave', 'plane', 'var(--s-leave)', 'Approved leave for this day'],
    ['waiting', 'Waiting for reader', r => r.status === 'no_data', 'finger', 'var(--s-none)', 'The reader has not sent this day\'s punches yet'],
    ['fix', 'Incomplete', r => !!r.flag, 'edit', 'var(--s-late)', 'A punch is missing or unusual: HR should fix it'],
  ];
  const test = CARDS.find(c => c[0] === only)?.[2];
  const counts = Object.fromEntries(CARDS.map(([k, , f]) => [k, rows.filter(f).length]));
  const s = find.trim().toLowerCase();
  const shown = useMemo(() => {
    const list = rows.filter(r => (!test || test(r)) && match(s, r.full_name, r.employee_no, r.department));
    const [key, dir] = sort;
    // Names as people read them: case and repeated spaces (common in names typed on the reader) do not count.
    const name = r => r.full_name.replace(/\s+/g, ' ').trim();
    const byName = (a, b) => name(a).localeCompare(name(b), undefined, { sensitivity: 'base' });
    const val = r => key === 'in' ? (minOf(r.check_in) ?? 9999) : STATUS_ORDER.indexOf(vis(r, isToday));
    return [...list].sort((a, b) => (key === 'name' ? byName(a, b) : val(a) - val(b) || byName(a, b)) * dir);
  }, [rows, test, s, sort, isToday]);   // eslint-disable-line react-hooks/exhaustive-deps
  const sortBy = key => setSort(([k, dir]) => [key, k === key ? -dir : 1]);
  const SortTh = ({ k, children, className = '' }) => <th className={className} aria-sort={sort[0] === k ? (sort[1] > 0 ? 'ascending' : 'descending') : 'none'}>
    <button className="th-sort" onClick={() => sortBy(k)}>{children}<span aria-hidden="true">{sort[0] === k ? (sort[1] > 0 ? ' ▲' : ' ▼') : ' ↕'}</span></button></th>;

  // Hours: what was worked once someone has left; while they are still in today, the time so far.
  const soFar = r => { const end = onBreak(r) ? minOf(r.break_out) : nowMin(); const away = r.break_out && r.break_in ? minOf(r.break_in) - minOf(r.break_out) : 0; return Math.max(0, end - minOf(r.check_in) - away); };
  const worked = r => r.check_in && r.check_out ? `${hours(r.worked_min)} h` : isToday && r.check_in ? <span className="soft">{hours(soFar(r))} h so far</span> : <span className="soft">–</span>;
  // One time cell: the time, or an amber "No check-out" when that punch is missing on a finished day.
  const time = (r, field, cls = '', extra = null) => {
    const miss = MISSING[r.flag];
    if (r[field]) return <><span className={'tm ' + cls}>{fmtTime(r[field])}</span>{extra}</>;
    if (miss && miss[0] === field) return <span className="tag warn">{miss[1]}</span>;
    return <span className="soft">–</span>;
  };
  const note = r => {
    const parts = [];
    if (r.flag && !MISSING[r.flag]) parts.push(<span key="f" className="tag warn">{FLAG_TEXT[r.flag] || 'Needs a look'}</span>);
    if (r.manual) parts.push(<span key="m" className="tag">Set by HR</span>);
    for (const x of r.sources || []) parts.push(<span key={x} className="src-note"><Icon name={x === 'device' ? 'finger' : x === 'import' ? 'download' : 'phone'} />{SOURCE[x] || x}</span>);
    return parts.length ? <div className="notes">{parts}</div> : <span className="soft">–</span>;
  };

  const xlsx = `/api/attendance/day.xlsx?date=${date}&department_id=${dept}`;
  return (
    <Page wide title="Daily attendance" hint={`Every employee's check-in, break and check-out times for the chosen day. ${fmtDate(date)}${isToday ? ' (today)' : ''}.`}
      actions={<>{tabs}<input type="date" value={date} max={todayISO()} onChange={e => e.target.value && setDate(e.target.value)} aria-label="Day" /></>}>
      {/* Only for a day the reader has not fully sent yet (its last contact is on or before that day). */}
      <ReaderBanner coverage={d?.coverage && new Date(new Date(d.coverage).getTime() + 3 * 36e5).toISOString().slice(0, 10) <= date ? d.coverage : null} hr={canFix}>
        Punches made since then have not reached the system yet, so people who came in may show as <em>Not in yet</em> or <em>Waiting for reader</em>, not absent. The day fills in by itself once the reader is connected again.
      </ReaderBanner>
      <ErrorNote>{error}</ErrorNote>

      {d && <div className="stats reg-cards">{CARDS.filter(([k]) => counts[k] > 0 || ['in', 'late', 'absent'].includes(k)).map(([k, label, , icon, tone, sub]) =>
        <Card key={k} k={k} n={counts[k]} label={label} sub={sub} tone={tone} icon={icon} on={only === k} onPick={x => setOnly(only === x ? '' : x)} />)}</div>}

      <div className="reg-tools">
        <DeptSelect user={user} value={dept} onChange={setDept} />
        <input type="search" placeholder="Find a name, ID or department" value={find} onChange={e => setFind(e.target.value)} aria-label="Find a person" />
        {only && <button className="quiet" onClick={() => setOnly('')}>Show everyone ✕</button>}
        <a className="button push" href={xlsx}><Icon name="download" />Export to Excel</a>
      </div>

      <div className="reg-help">
        <div className="legend reg-legend">{LEGEND.map(([k]) => <span key={k}><i className={'sq-key s-' + k}>{LOOK[k].mark}</i>{LOOK[k].label}</span>)}</div>
        <button className="link" onClick={() => setHelp(!help)} aria-expanded={help}>{help ? 'Hide the explanation' : 'What do these mean?'}</button>
      </div>
      {help && <div className="reg-explain">
        <dl>{LEGEND.map(([k, text]) => <div key={k}><dt><StatusChip status={k} /></dt><dd>{text}{k === 'late' && lateAfter != null ? ` (after ${clock(lateAfter)})` : ''}.</dd></div>)}</dl>
        <p className="hint"><b>Not in yet</b>: expected today, no punch so far. <b>Absent</b>: the working day is over, with no punch and no leave. <b>Waiting for reader</b>: the fingerprint reader has not sent its punches yet, so the day is not final. <b>Incomplete</b>: a punch is missing (an amber tag shows which one) and HR should fix it.</p>
      </div>}

      <section className="panel reg-panel">
        {!d ? <div className="skeleton" /> : shown.length ? <div className="table-wrap flat"><table className="register">
          <thead><tr><SortTh k="name">Employee</SortTh><SortTh k="in">Check-in</SortTh><th>Break-out</th><th>Break-in</th><th>Check-out</th>
            <th className="num">Hours worked</th><SortTh k="status">Status</SortTh><th>Note</th>{canFix && <th><span className="sr-only">Fix</span></th>}</tr></thead>
          <tbody>{shown.map(r => { const v = vis(r, isToday); return (
            <tr key={r.employee_id} className={'row-' + v}>
              <td><Link className="who" to={`/people/${r.employee_id}`}><Avatar name={r.full_name} /><div><strong>{r.full_name}</strong><small>{[r.employee_no, r.department].filter(Boolean).join(' · ')}</small><span className="mob-st"><StatusChip status={v} /></span></div></Link></td>
              <td>{time(r, 'check_in', r.late_min > 0 ? 'is-late' : 'is-ok', r.late_min > 0 && <small className="late"> +{r.late_min} min</small>)}</td>
              <td>{time(r, 'break_out', 'is-break')}</td>
              <td>{!r.break_in && v === 'break' ? <span className="tag brk">On break</span>
                : time(r, 'break_in', r.long_break_min > 0 ? 'is-late' : 'is-ok', r.long_break_min > 0 && <small className="late"> +{r.long_break_min} min over</small>)}</td>
              <td>{time(r, 'check_out')}</td>
              <td className="num">{worked(r)}</td>
              <td><StatusChip status={v} /></td>
              <td>{note(r)}</td>
              {canFix && <td className="act">{r.employee_id !== user.id && r.status !== 'off' && <button className="quiet" onClick={() => setFix(r)}>Fix</button>}</td>}
            </tr>); })}</tbody>
        </table></div> : <Empty>{rows.length ? 'Nobody matches. Clear the search or the card filter.' : 'Nobody works here on this day.'}</Empty>}
        {d && <p className="hint reg-foot">{shown.length} of {rows.length} {rows.length === 1 ? 'person' : 'people'} · times are East Africa Time{canFix ? ' · Fix corrects a day; the original punches are kept and the change is recorded in the history' : ''}.</p>}
      </section>
      {fix && <FixRecord record={{ ...fix, date }} onClose={() => setFix(null)} onDone={() => { setFix(null); reload(); }} />}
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
