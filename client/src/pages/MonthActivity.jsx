// Reports for HR and payroll: every employee's month in one table, late / absent / missing-punch views,
// and one employee's month day by day. All figures come from the server (server/src/monthReport.js), which
// adds them up from the daily rows, so the summary, the individual report and the files always agree.
// Information only: nothing here calculates pay or deductions.
import { useEffect, useState } from 'react';
import { api, useLoad, useAction, usePrefs, Page, Empty, Icon, Stat, ErrorNote, hours, todayISO } from '../lib.jsx';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
// The views in the Reports navigation. Each list view is the monthly report with one status filter.
const VIEWS = [
  { key: 'summary', label: 'Monthly attendance summary' },
  { key: 'late', label: 'Late employees', status: 'late', dates: 'late', hint: 'Only people who were late at least once, with the dates they were late.' },
  { key: 'absent', label: 'Absent employees', status: 'absent', dates: 'absent', hint: 'Only people who were absent at least once, with the dates they were absent.' },
  { key: 'missing', label: 'Missing punches', status: 'missing', dates: 'missing', hint: 'Only people with a missing check-in or check-out, with the dates.' },
  { key: 'person', label: 'Individual employee report' },
];
// Extra filters on the summary view.
const MORE = [['all', 'All employees'], ['attention', 'Needing review'], ['incomplete', 'Incomplete attendance'], ['corrected', 'Corrected by HR'],
  ['leave', 'On leave'], ['breaks', 'Break problems']];
const DAY = {
  present: 'Present', late: 'Late', half_day: 'Late (half day)', absent: 'Absent', leave: 'On leave', holiday: 'Holiday',
  extra: 'Extra day', not_in: 'Not in yet', off: 'Day off', upcoming: 'Upcoming', not_employed: 'Not employed',
};
const FLAG = { missing_in: 'Missing check-in', missing_out: 'Missing check-out', missing_break_out: 'Missing break-out', missing_break_in: 'Missing break-in',
  missing_break: 'No break punches', conflicting_punches: 'Punches differ from the correction', unscheduled: 'Worked on a non-working day',
  field: 'Checked in outside the office', long_day: 'Unusually long day', short_day: 'Unusually short day', night_punch: 'Punch at night' };
const BREAK = { long: 'Long break', missing_in: 'Went out, no return punched', on_break: 'On break now', none: 'No break punched', not_analysed: 'Breaks not analysed yet' };
const EXC = { pending: 'Unresolved', under_review: 'Under review', held: 'Waiting for reader data', resolved: 'Resolved' };
const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
// Filters on the individual report's daily table (server: monthReport.js DATE_KINDS).
const DAY_FILTERS = [['all', 'All days'], ['late', 'Late'], ['absent', 'Absent'], ['leave', 'On leave'], ['missing', 'Missing punches'],
  ['incomplete', 'Incomplete'], ['corrected', 'Corrected']];

// 95 -> "1 h 35", 40 -> "40 min", 0 -> "–"
const dur = m => !m ? '–' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
const num = n => n ? String(+n.toFixed(1)) : '0';
const clock = m => m == null ? '' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const DayStatus = ({ s }) => <span className={'status status-' + s}>{DAY[s] || s}</span>;
const monthName = m => `${MONTHS[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}`;

export function MonthActivity({ user, others }) {
  const now = todayISO();
  const [view, setView] = useState('summary');
  const [year, setYear] = useState(+now.slice(0, 4));
  const [mon, setMon] = useState(+now.slice(5, 7));
  const [dept, setDept] = useState('');
  const [more, setMore] = useState('all');
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [personId, setPersonId] = useState('');
  useEffect(() => { const id = setTimeout(() => setSearch(typed.trim()), 350); return () => clearTimeout(id); }, [typed]);
  const [setup] = useLoad('/setup');
  const [people] = useLoad('/employees');
  const month = `${year}-${String(mon).padStart(2, '0')}`;
  const v = VIEWS.find(x => x.key === view);
  const open = id => { setPersonId(String(id)); setView('person'); };
  const choose = <>
    <select value={mon} onChange={e => setMon(+e.target.value)} aria-label="Month">{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select>
    <select value={year} onChange={e => setYear(+e.target.value)} aria-label="Year">{[0, 1, 2, 3].map(n => +now.slice(0, 4) - n).map(y => <option key={y}>{y}</option>)}</select>
  </>;
  const tracked = (people || []).filter(p => p.track_attendance && (p.active || (p.left_on && p.left_on >= `${month}-01`)));
  const employeePicker = <select value={personId} onChange={e => e.target.value ? open(e.target.value) : setPersonId('')} aria-label="Employee">
    <option value="">{view === 'person' ? 'Choose an employee…' : 'All employees'}</option>
    {tracked.map(p => <option key={p.id} value={p.id}>{p.full_name} ({p.employee_no})</option>)}</select>;

  return (
    <Page wide title="Reports" hint="Monthly attendance for HR and payroll review. Choose a month, then a view. Nothing here calculates pay."
      actions={others}>
      <nav className="tabs report-tabs" role="tablist" aria-label="Report">
        {VIEWS.map(x => <button key={x.key} role="tab" aria-selected={view === x.key} className={view === x.key ? 'on' : ''} onClick={() => setView(x.key)}>{x.label}</button>)}
      </nav>
      {view === 'person'
        ? <PersonMonth id={personId} month={month} user={user} picker={<div className="filters">{choose}{employeePicker}</div>} onBack={() => setView('summary')} />
        : <Summary {...{ v, setup, month, dept, setDept, more, setMore, typed, setTyped, search, now, open, choose, employeePicker }} />}
    </Page>
  );
}

function Summary({ v, setup, month, dept, setDept, more, setMore, typed, setTyped, search, now, open, choose, employeePicker }) {
  const status = v.status || more;
  const qs = new URLSearchParams({ month, department_id: dept, status, search }).toString();
  const [data, , error] = useLoad(`/reports/month?${qs}`);
  const people = data?.people || [];
  const sum = k => people.reduce((n, p) => n + p.totals[k], 0);
  const review = people.filter(p => p.attention.length).length;
  const label = monthName(month);
  const title = v.status ? v.label : MORE.find(m => m[0] === more)[1];
  return <>
    <div className="filters">
      {choose}
      <select value={dept} onChange={e => setDept(e.target.value)} aria-label="Department"><option value="">All departments</option>{setup?.departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select>
      {employeePicker}
      <input type="search" value={typed} onChange={e => setTyped(e.target.value)} placeholder="Search name or employee ID" aria-label="Search by name or employee ID" />
    </div>
    {!v.status && <div className="filters">
      {MORE.map(([k, l]) => <button key={k} className={more === k ? 'on' : ''} onClick={() => setMore(k)}>{l}</button>)}
    </div>}
    <div className="report-head">
      <div><h2>{title} · {label}</h2>
        <p className="hint">{v.hint || 'Every employee whose attendance is recorded. Click a name to see their whole month day by day.'}
          {data && data.until < data.to ? ` Figures up to today (${data.until}).` : ''}</p></div>
      <div className="actions">
        <a className="button" href={`/api/reports/month.pdf?${qs}`}><Icon name="download" />PDF</a>
        <a className="button primary" href={`/api/reports/month.xlsx?${qs}`}><Icon name="download" />Excel</a>
        <button onClick={() => window.print()}>Print</button>
      </div>
    </div>
    <p className="print-only print-title">Trade Ethiopia · {title} · {label}</p>
    <ErrorNote>{error}</ErrorNote>
    {month > now.slice(0, 7) && <p className="notice">This month has not started yet.</p>}

    {people.length > 0 && <>
      <h3 className="section-title">Payroll preparation summary</h3>
      <div className="stats month-stats">
        <Stat label="Employees" value={people.length} sub="in this selection" />
        <Stat label="Present days" value={sum('present_days')} sub={`of ${sum('scheduled_days')} working days`} />
        <Stat label="Late occurrences" value={sum('late_days')} sub={sum('late_min') ? `${dur(sum('late_min'))} in all` : 'nobody late'} tone={sum('late_days') ? 'gold' : ''} />
        <Stat label="Absent days" value={num(sum('absent_days'))} tone={sum('absent_days') ? 'red' : ''} />
        <Stat label="Approved leave days" value={num(sum('leave_days'))} />
        <Stat label="Missing punches" value={sum('missing_in') + sum('missing_out')} sub={`${sum('missing_in')} check-in · ${sum('missing_out')} check-out`} tone={sum('missing_in') + sum('missing_out') ? 'gold' : ''} />
        {sum('waiting_days') > 0 && <Stat label="Waiting for reader data" value={sum('waiting_days')} sub="not counted as absent or missing until the reader's data arrives" tone="gold" />}
        <Stat label="Need review" value={review} sub={`before payroll: late ${data.thresholds.late_days}+ times, absent ${data.thresholds.absent_days}+ days, incomplete days, long breaks`} tone={review ? 'gold' : ''} />
      </div>
    </>}

    {people.length ? (
      <div className="table-wrap" style={{ marginTop: '1.25rem' }}><table className="month-table">
        <thead><tr><th>Employee</th><th>Department</th><th className="num">Working days</th><th className="num">Present</th><th className="num">Late</th>
          <th className="num">Absent</th><th className="num">Leave</th><th className="num">No check-in</th><th className="num">No check-out</th>
          <th className="num">Hours</th><th className="num">Break time</th><th>{v.dates ? `${v.label.split(' ')[0]} dates` : 'Needs review'}</th><th className="no-print"></th></tr></thead>
        <tbody>{people.map(({ employee: e, totals: t, attention, dates }) => (
          <tr key={e.id} className="clickable" onClick={() => open(e.id)}>
            <td><button className="link" onClick={ev => { ev.stopPropagation(); open(e.id); }}><strong>{e.full_name}</strong></button><small>{e.employee_no}{e.job_title ? ` · ${e.job_title}` : ''}</small></td>
            <td>{e.department || '–'}</td>
            <td className="num">{t.scheduled_days}</td>
            <td className="num">{t.present_days}</td>
            <td className="num">{t.late_days ? <>{t.late_days}<small>{dur(t.late_min)}</small></> : '–'}</td>
            <td className="num">{t.absent_days ? num(t.absent_days) : '–'}</td>
            <td className="num">{t.leave_days ? num(t.leave_days) : '–'}</td>
            <td className="num">{t.missing_in || '–'}</td>
            <td className="num">{t.missing_out || '–'}</td>
            <td className="num">{hours(t.worked_min)}</td>
            <td className="num">{dur(t.break_min)}</td>
            <td>{v.dates
              ? <span className="tags">{dates[v.dates].map(d => <span key={d} className={'flag-chip ' + v.dates}>{+d.slice(8)} {MONTHS[+d.slice(5, 7) - 1].slice(0, 3)}</span>)}</span>
              : attention.length ? <span className="tags">{attention.map(a => <span key={a.key} className={'flag-chip ' + a.key}>{a.text}</span>)}</span> : <span className="muted">–</span>}</td>
            <td className="no-print"><button onClick={ev => { ev.stopPropagation(); open(e.id); }}>View details</button></td>
          </tr>))}</tbody>
        {people.length > 1 && <tfoot><tr><td><strong>Total</strong></td><td></td><td className="num">{sum('scheduled_days')}</td><td className="num">{sum('present_days')}</td>
          <td className="num">{sum('late_days')}</td><td className="num">{num(sum('absent_days'))}</td><td className="num">{num(sum('leave_days'))}</td>
          <td className="num">{sum('missing_in')}</td><td className="num">{sum('missing_out')}</td><td className="num">{hours(sum('worked_min'))}</td>
          <td className="num">{dur(sum('break_min'))}</td><td></td><td className="no-print"></td></tr></tfoot>}
      </table></div>
    ) : data && <Empty>{v.status ? `Nobody matches "${v.label.toLowerCase()}" in ${label}.` : `No one matches these filters in ${label}.`}</Empty>}
  </>;
}

function PersonMonth({ id, month, user, picker, onBack }) {
  const { fmtDate, fmtTime } = usePrefs();
  const [r, reload, error] = useLoad(id ? `/reports/month/${id}?month=${month}` : null);
  const [only, setOnly] = useState('all');
  const act = useAction();
  const isHr = ['hr', 'admin'].includes(user?.role);
  const label = monthName(month);
  const back = <button onClick={onBack}>← Back to reports</button>;
  if (!id) return <>{picker}<Empty>Choose an employee to see their attendance for {label}, day by day.</Empty></>;
  if (error) return <>{picker}<div className="report-head"><div /><div className="actions">{back}</div></div><ErrorNote>{error}</ErrorNote></>;
  if (!r || r.month !== month || String(r.employee.id) !== String(id)) return <>{picker}<p className="muted">Loading…</p></>;
  const e = r.employee, t = r.totals;
  const qs = `month=${month}&employee_id=${id}`;
  const recalc = () => act.run(async () => { await api('/attendance/reprocess', { method: 'POST', body: { from: r.from, to: r.until } }); reload(); });
  const time = ts => ts ? fmtTime(ts) : '';
  const shown = only === 'all' ? r.days : r.days.filter(d => r.dates[only].includes(d.date));
  return <>
    {picker}
    <div className="report-head">
      <div><h2>{e.full_name} · {label}</h2><p className="hint">Individual monthly attendance report{r.until < r.to ? `, up to ${fmtDate(r.until)}` : ''}.</p></div>
      <div className="actions">{back}
        <a className="button" href={`/api/reports/month.xlsx?${qs}`}><Icon name="download" />Excel</a>
        <a className="button primary" href={`/api/reports/month.pdf?${qs}`}><Icon name="download" />PDF</a>
        <button onClick={() => window.print()}>Print</button></div>
    </div>
    <p className="print-only print-title">Trade Ethiopia · Monthly attendance activity · {label}</p>
    <dl className="month-info">
      <div><dt>Full name</dt><dd>{e.full_name}</dd></div>
      <div><dt>Employee ID</dt><dd>{e.employee_no}</dd></div>
      <div><dt>Department</dt><dd>{e.department || '–'}</dd></div>
      <div><dt>Job position</dt><dd>{e.job_title || '–'}</dd></div>
      <div><dt>Month</dt><dd>{label}</dd></div>
    </dl>

    {t.breaks_not_analysed > 0 && <div className="notice no-print">
      {t.breaks_not_analysed} {t.breaks_not_analysed === 1 ? 'day was' : 'days were'} recorded before breaks were tracked, so their breaks are not analysed yet.
      {isHr ? <> Recalculating the month reads the punches again with the same rules; days changed by HR are kept.{' '}
        <button onClick={recalc} disabled={act.busy}>{act.busy ? 'Recalculating…' : 'Recalculate this month'}</button></> : ' HR can recalculate the month.'}
    </div>}
    <ErrorNote>{act.error}</ErrorNote>

    <div className="stats month-stats">
      <Stat label="Working days" value={t.scheduled_days} sub={t.holidays ? `${t.holidays} public holiday${t.holidays === 1 ? '' : 's'} not counted` : 'from the schedule'} />
      <Stat label="Present" value={t.present_days} sub={t.extra_days ? `plus ${t.extra_days} extra day${t.extra_days === 1 ? '' : 's'}` : 'days'} />
      <Stat label="Late" value={t.late_days} unit="days" sub={t.late_min ? `${dur(t.late_min)} in all` : 'never late'} tone={t.late_days ? 'gold' : ''} on={only === 'late'} onClick={() => setOnly(only === 'late' ? 'all' : 'late')} />
      <Stat label="Absent" value={num(t.absent_days)} unit="days" tone={t.absent_days ? 'red' : ''} on={only === 'absent'} onClick={() => setOnly(only === 'absent' ? 'all' : 'absent')} />
      <Stat label="Approved leave" value={num(t.leave_days)} unit="days" on={only === 'leave'} onClick={() => setOnly(only === 'leave' ? 'all' : 'leave')} />
      <Stat label="Missing check-in" value={t.missing_in} tone={t.missing_in ? 'gold' : ''} />
      <Stat label="Missing check-out" value={t.missing_out} tone={t.missing_out ? 'gold' : ''} />
      <Stat label="Hours worked" value={hours(t.worked_min)} unit="h" sub={`break time ${dur(t.break_min)}`} />
    </div>
    <div className="stats month-stats">
      <Stat label="Breaks punched" value={t.breaks_total} sub={t.multiple_break_days ? `${t.multiple_break_days} day${t.multiple_break_days === 1 ? '' : 's'} with more than one` : `on ${t.break_days} day${t.break_days === 1 ? '' : 's'}`} />
      <Stat label="Average break" value={dur(t.avg_break_min)} sub="complete breaks only" />
      <Stat label="Longer than allowed" value={t.long_breaks} sub={t.long_break_min ? `${dur(t.long_break_min)} over in all` : 'none'} tone={t.long_breaks ? 'gold' : ''} />
      <Stat label="No return from break" value={t.missing_break_in} tone={t.missing_break_in ? 'gold' : ''} />
      <Stat label="Corrected by HR" value={t.corrected_days} sub={t.open_exceptions ? `${t.open_exceptions} exception${t.open_exceptions === 1 ? '' : 's'} still open` : 'no open exceptions'} tone={t.open_exceptions ? 'gold' : ''} />
    </div>
    {r.attention.length > 0 && <p className="review-line"><strong>Review before payroll:</strong> <span className="tags">{r.attention.map(a => <span key={a.key} className={'flag-chip ' + a.key}>{a.text}</span>)}</span></p>}

    <div className="filters day-filters">
      {DAY_FILTERS.map(([k, l]) => { const n = k === 'all' ? r.days.length : r.dates[k].length;
        return <button key={k} className={only === k ? 'on' : ''} onClick={() => setOnly(k)} disabled={!n && k !== 'all'}>{l} <span className="n">{n}</span></button>; })}
    </div>
    <div className="table-wrap"><table className="month-table month-days">
      <thead><tr><th>Date</th><th>Scheduled shift</th><th>Check-in</th><th>Break-out</th><th>Break-in</th><th>Check-out</th><th className="num">Worked</th>
        <th className="num">Break</th><th className="num">Late</th><th>Status</th><th>Exception</th><th>Notes</th></tr></thead>
      <tbody>{shown.map(d => {
        const quiet = ['off', 'upcoming', 'not_employed', 'holiday'].includes(d.status);
        const notes = [d.holiday, d.leave_type && (d.status === 'leave' || d.leave_part) ? `${d.leave_type}${d.leave_part && d.leave_part < 1 ? ' (half day)' : ''}` : null,
          d.flag && !['missing_in', 'missing_out'].includes(d.flag) ? FLAG[d.flag] : null,
          d.break_state && d.break_state !== 'ok' && d.break_state !== 'missing_in' ? (d.break_state === 'long' ? `Break ${d.long_break_min} min over` : BREAK[d.break_state]) : null,
          d.break_count > 1 ? `${d.break_count} breaks` : null, d.manual && d.note ? d.note : null,
          d.correction_waiting ? 'Correction request waiting' : null, d.overtime_status === 'pending' ? 'Overtime to approve' : null,
          d.worked_out ? 'Not recorded yet (worked out)' : null].filter(Boolean);
        const miss = <em className="missing">missing</em>;
        return (
          <tr key={d.date} className={quiet ? 'quiet' : d.flag || d.break_state === 'missing_in' ? 'warn' : d.status === 'absent' ? 'bad' : ''}>
            <td><strong>{fmtDate(d.date)}</strong><small>{WEEKDAY[d.weekday]}</small></td>
            <td>{d.shift ? `${clock(d.shift.start_min)}–${clock(d.shift.end_min)}` : <span className="muted">–</span>}</td>
            <td>{time(d.check_in) || (d.flag === 'missing_in' ? miss : '')}</td>
            <td>{time(d.break_out)}</td>
            <td>{time(d.break_in) || (d.break_state === 'missing_in' ? miss : '')}</td>
            <td>{time(d.check_out) || (d.flag === 'missing_out' ? miss : '')}</td>
            <td className="num">{d.worked_min ? hours(d.worked_min) : ''}</td>
            <td className="num">{d.break_out && d.break_in ? dur(d.break_min) : d.break_out ? <em className="missing">incomplete</em> : ''}</td>
            <td className="num">{d.late_min ? `${d.late_min} min` : ''}</td>
            <td><DayStatus s={d.status} />
              {d.flag === 'missing_in' && <span className="flag-chip missing">Missing check-in</span>}
              {d.flag === 'missing_out' && <span className="flag-chip missing">Missing check-out</span>}
              {d.break_state === 'missing_in' && <span className="flag-chip missing">Incomplete</span>}
              {d.manual && <span className="flag-chip corrected">Corrected</span>}</td>
            <td>{d.exception_status ? <span className={'exc exc-' + d.exception_status}>{EXC[d.exception_status]}</span> : ''}</td>
            <td className="notes">{notes.join(' · ')}</td>
          </tr>);
      })}</tbody>
      {only === 'all' && <tfoot><tr><td><strong>Month</strong></td><td colSpan={5}>{t.present_days} present · {t.late_days} late · {num(t.absent_days)} absent · {num(t.leave_days)} leave</td>
        <td className="num">{hours(t.worked_min)}</td><td className="num">{dur(t.break_min)}</td><td className="num">{t.late_min ? `${t.late_min} min` : ''}</td><td colSpan={3}></td></tr></tfoot>}
    </table></div>
    <p className="hint legend">
      Times are Ethiopian local time. Worked hours take the scheduled break off (or the actual time away, if longer).
      A break is counted only when both the break-out and the break-in were punched; an incomplete break is never counted as zero minutes.
      One punch in the middle of the day cannot be told apart from leaving early, so it appears as "went out, no return punched".
      Days off, public holidays and approved leave are never counted as absences, and nobody is absent before their working day starts.
      Original punches are kept unchanged; days corrected by HR are marked "Corrected", and their exception shows as resolved.
    </p>
  </>;
}
