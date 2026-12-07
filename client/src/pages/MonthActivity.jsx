// Monthly attendance activity: every person's month for HR and payroll, and one person's month day by day.
// All figures come from the server (server/src/monthReport.js), which adds them up from the daily rows,
// so the totals here always match the table. Information only: nothing here calculates pay.
import { useEffect, useState } from 'react';
import { api, useLoad, useAction, usePrefs, Page, Empty, Icon, Stat, ErrorNote, hours, todayISO } from '../lib.jsx';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const FILTERS = [['all', 'Everyone'], ['attention', 'Needs attention'], ['late', 'Late'], ['absent', 'Absent'], ['leave', 'On leave'],
  ['missing', 'Missing punches'], ['breaks', 'Break problems'], ['corrected', 'Corrected by HR']];
const DAY = {
  present: 'Present', late: 'Late', half_day: 'Late (half day)', absent: 'Absent', leave: 'On leave', holiday: 'Holiday',
  extra: 'Extra day', not_in: 'Not in yet', off: 'Day off', upcoming: 'Upcoming', not_employed: 'Not employed',
};
const FLAG = { missing_in: 'No check-in recorded', missing_out: 'No check-out recorded', unscheduled: 'Worked on a non-working day', field: 'Checked in outside the office' };
const BREAK = { long: 'Longer than allowed', missing_in: 'Went out, no return punched', on_break: 'On break now', none: 'No break punched', not_analysed: 'Not analysed yet' };
const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// 95 -> "1 h 35", 40 -> "40 min", 0 -> "–"
const dur = m => !m ? '–' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`;
const num = n => n ? String(+n.toFixed(1)) : '–';
const DayStatus = ({ s }) => <span className={'status status-' + s}>{DAY[s] || s}</span>;

export function MonthActivity({ user, switcher }) {
  const now = todayISO();
  const [year, setYear] = useState(+now.slice(0, 4));
  const [mon, setMon] = useState(+now.slice(5, 7));
  const [dept, setDept] = useState('');
  const [status, setStatus] = useState('all');
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const [personId, setPersonId] = useState(null);
  useEffect(() => { const id = setTimeout(() => setSearch(typed.trim()), 350); return () => clearTimeout(id); }, [typed]);
  const [setup] = useLoad('/setup');
  const month = `${year}-${String(mon).padStart(2, '0')}`;
  const qs = new URLSearchParams({ month, department_id: dept, status, search }).toString();

  if (personId) return <PersonMonth id={personId} month={month} user={user} onBack={() => setPersonId(null)} />;
  return <Summary {...{ user, switcher, setup, qs, month, year, setYear, mon, setMon, dept, setDept, status, setStatus, typed, setTyped, now, open: setPersonId }} />;
}

function Summary({ switcher, setup, qs, month, year, setYear, mon, setMon, dept, setDept, status, setStatus, typed, setTyped, now, open }) {
  const [data, , error] = useLoad(`/reports/month?${qs}`);
  const people = data?.people || [];
  const sum = k => people.reduce((n, p) => n + p.totals[k], 0);
  const label = `${MONTHS[mon - 1]} ${year}`;
  return (
    <Page wide title="Monthly activity" hint={`${label}${data && data.until < data.to ? `, up to today` : ''}. Each person's month for HR and payroll review: days, lateness, absences, leave, missing punches and breaks. Click a name for the day-by-day record. Nothing here calculates pay.`}
      actions={<>{switcher}
        <a className="button" href={`/api/reports/month.pdf?${qs}`}><Icon name="download" />PDF</a>
        <a className="button primary" href={`/api/reports/month.xlsx?${qs}`}><Icon name="download" />Excel</a>
        <button onClick={() => window.print()}>Print</button></>}>
      <div className="filters">
        <select value={mon} onChange={e => setMon(+e.target.value)} aria-label="Month">{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</select>
        <select value={year} onChange={e => setYear(+e.target.value)} aria-label="Year">{[0, 1, 2, 3].map(n => +now.slice(0, 4) - n).map(y => <option key={y}>{y}</option>)}</select>
        <select value={dept} onChange={e => setDept(e.target.value)} aria-label="Department"><option value="">All departments</option>{setup?.departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select>
        <input type="search" value={typed} onChange={e => setTyped(e.target.value)} placeholder="Name or employee ID" aria-label="Search by name or employee ID" />
      </div>
      <div className="filters">
        {FILTERS.map(([k, l]) => <button key={k} className={status === k ? 'on' : ''} onClick={() => setStatus(k)}>{l}</button>)}
      </div>
      <p className="print-only print-title">Monthly attendance activity · {label}</p>
      <ErrorNote>{error}</ErrorNote>
      {month > now.slice(0, 7) && <p className="notice">This month has not started yet.</p>}
      {people.length > 0 && <div className="stats month-stats">
        <Stat label="People" value={people.length} sub={status === 'all' ? 'in this selection' : FILTERS.find(f => f[0] === status)[1].toLowerCase()} />
        <Stat label="Days present" value={sum('present_days')} sub={`of ${sum('scheduled_days')} working days`} />
        <Stat label="Late" value={sum('late_days')} unit="days" sub={sum('late_min') ? `${dur(sum('late_min'))} in all` : 'nobody late'} tone={sum('late_days') ? 'gold' : ''} />
        <Stat label="Absent" value={num(sum('absent_days')) === '–' ? 0 : num(sum('absent_days'))} unit="days" tone={sum('absent_days') ? 'red' : ''} />
        <Stat label="Missing punches" value={sum('missing_in') + sum('missing_out')} sub="check-in or check-out" />
        <Stat label="Need attention" value={people.filter(p => p.attention.length).length} sub={`late ${data.thresholds.late_days}+ times, absent ${data.thresholds.absent_days}+ days, incomplete days, long breaks`} />
      </div>}
      {people.length ? (
        <div className="table-wrap" style={{ marginTop: '1.25rem' }}><table className="month-table">
          <thead><tr><th>Name</th><th className="num">Working days</th><th className="num">Present</th><th className="num">Late</th><th className="num">Absent</th>
            <th className="num">Leave</th><th className="num">Missing punches</th><th className="num">Hours</th><th className="num">Breaks</th><th>Needs attention</th></tr></thead>
          <tbody>{people.map(({ employee: e, totals: t, attention }) => (
            <tr key={e.id} className="clickable" onClick={() => open(e.id)}>
              <td><button className="link" onClick={ev => { ev.stopPropagation(); open(e.id); }}><strong>{e.full_name}</strong></button><small>{e.employee_no}{e.department ? ` · ${e.department}` : ''}</small></td>
              <td className="num">{t.scheduled_days}</td>
              <td className="num">{t.present_days}</td>
              <td className="num">{t.late_days ? <>{t.late_days}<small>{dur(t.late_min)}</small></> : '–'}</td>
              <td className="num">{num(t.absent_days)}</td>
              <td className="num">{num(t.leave_days)}</td>
              <td className="num">{t.missing_in + t.missing_out || '–'}</td>
              <td className="num">{hours(t.worked_min)}</td>
              <td className="num">{t.breaks_total ? <>{t.breaks_total}<small>{t.long_breaks ? `${t.long_breaks} long` : `avg ${dur(t.avg_break_min)}`}</small></> : '–'}</td>
              <td>{attention.length ? <span className="tags">{attention.map(a => <span key={a.key} className={'flag-chip ' + a.key}>{a.text}</span>)}</span> : <span className="muted">–</span>}</td>
            </tr>))}</tbody>
        </table></div>
      ) : data && <Empty>No one matches these filters in {label}.</Empty>}
    </Page>
  );
}

function PersonMonth({ id, month, user, onBack }) {
  const { fmtDate, fmtTime } = usePrefs();
  const [r, reload, error] = useLoad(`/reports/month/${id}?month=${month}`);
  const act = useAction();
  const isHr = ['hr', 'admin'].includes(user?.role);
  const qs = `month=${month}&employee_id=${id}`;
  const label = `${MONTHS[+month.slice(5) - 1]} ${month.slice(0, 4)}`;
  if (error) return <Page wide title="Monthly activity" actions={<button onClick={onBack}>Back to everyone</button>}><ErrorNote>{error}</ErrorNote></Page>;
  if (!r) return <Page wide title="Monthly activity"><p className="muted">Loading…</p></Page>;
  const e = r.employee, t = r.totals;
  const recalc = () => act.run(async () => { await api('/attendance/reprocess', { method: 'POST', body: { from: r.from, to: r.until } }); reload(); });
  const time = ts => ts ? fmtTime(ts) : '';
  return (
    <Page wide title={e.full_name} hint={`${label} · attendance activity`}
      actions={<><button onClick={onBack}>Back to everyone</button>
        <a className="button" href={`/api/reports/month.xlsx?${qs}`}><Icon name="download" />Excel</a>
        <a className="button primary" href={`/api/reports/month.pdf?${qs}`}><Icon name="download" />PDF</a>
        <button onClick={() => window.print()}>Print</button></>}>
      <p className="print-only print-title">Monthly attendance activity · {label}</p>
      <dl className="month-info">
        <div><dt>Full name</dt><dd>{e.full_name}</dd></div>
        <div><dt>Employee ID</dt><dd>{e.employee_no}</dd></div>
        <div><dt>Department</dt><dd>{e.department || '–'}</dd></div>
        <div><dt>Job position</dt><dd>{e.job_title || '–'}</dd></div>
        <div><dt>Month</dt><dd>{label}{r.until < r.to ? ` (up to ${fmtDate(r.until)})` : ''}</dd></div>
      </dl>

      {t.breaks_not_analysed > 0 && <div className="notice no-print">
        {t.breaks_not_analysed} {t.breaks_not_analysed === 1 ? 'day was' : 'days were'} recorded before breaks were tracked, so their breaks are not analysed yet.
        {isHr ? <> Recalculating the month reads the punches again with the same rules; days changed by HR are kept.{' '}
          <button onClick={recalc} disabled={act.busy}>{act.busy ? 'Recalculating…' : 'Recalculate this month'}</button></> : ' HR can recalculate the month.'}
      </div>}
      <ErrorNote>{act.error}</ErrorNote>
      {t.worked_out_days > 0 && <p className="hint no-print">{t.worked_out_days} {t.worked_out_days === 1 ? 'day has' : 'days have'} not been recorded by the system yet; {t.worked_out_days === 1 ? 'it is' : 'they are'} worked out from the punches with the same rules.</p>}

      <h2 className="section-title">Month</h2>
      <div className="stats month-stats">
        <Stat label="Working days" value={t.scheduled_days} sub={t.holidays ? `${t.holidays} public holiday${t.holidays === 1 ? '' : 's'} not counted` : 'from the schedule'} />
        <Stat label="Present" value={t.present_days} sub={t.extra_days ? `plus ${t.extra_days} extra day${t.extra_days === 1 ? '' : 's'}` : 'days'} />
        <Stat label="Absent" value={num(t.absent_days) === '–' ? 0 : num(t.absent_days)} unit="days" tone={t.absent_days ? 'red' : ''} />
        <Stat label="Late" value={t.late_days} unit="days" sub={t.late_min ? `${dur(t.late_min)} in all` : 'never late'} tone={t.late_days ? 'gold' : ''} />
        <Stat label="Approved leave" value={num(t.leave_days) === '–' ? 0 : num(t.leave_days)} unit="days" />
        <Stat label="Missing check-in" value={t.missing_in} />
        <Stat label="Missing check-out" value={t.missing_out} />
        <Stat label="Hours worked" value={hours(t.worked_min)} unit="h" sub={t.early_min ? `left early ${dur(t.early_min)} in all` : 'breaks taken off'} />
      </div>

      <h2 className="section-title">Breaks</h2>
      <div className="stats month-stats">
        <Stat label="Breaks punched" value={t.breaks_total} sub={t.multiple_break_days ? `${t.multiple_break_days} day${t.multiple_break_days === 1 ? '' : 's'} with more than one` : `on ${t.break_days} day${t.break_days === 1 ? '' : 's'}`} />
        <Stat label="Break time" value={dur(t.break_min)} sub={`${t.complete_breaks} complete break${t.complete_breaks === 1 ? '' : 's'}`} />
        <Stat label="Average break" value={dur(t.avg_break_min)} sub="complete breaks only" />
        <Stat label="Longer than allowed" value={t.long_breaks} sub={t.long_break_min ? `${dur(t.long_break_min)} over in all` : 'none'} tone={t.long_breaks ? 'gold' : ''} />
        <Stat label="No return punched" value={t.missing_break_in} sub="went out, never punched back" tone={t.missing_break_in ? 'gold' : ''} />
        <Stat label="No break punched" value={t.no_break_days} sub="worked across the break" />
      </div>

      <h2 className="section-title">For HR and payroll</h2>
      {r.attention.length ? <ul className="attention-list">{r.attention.map(a => <li key={a.key} className={'flag-chip ' + a.key}>{a.text}</li>)}
        {t.corrected_days > 0 && <li className="flag-chip corrected">{t.corrected_days} day{t.corrected_days === 1 ? '' : 's'} corrected by HR</li>}</ul>
        : <p className="muted">Nothing needs attention this month{t.corrected_days ? ` (${t.corrected_days} day${t.corrected_days === 1 ? '' : 's'} corrected by HR)` : ''}.</p>}

      <h2 className="section-title">Day by day</h2>
      <div className="table-wrap"><table className="month-table month-days">
        <thead><tr><th>Date</th><th>Check-in</th><th>Break-out</th><th>Break-in</th><th>Check-out</th><th className="num">Break</th>
          <th className="num">Worked</th><th className="num">Late</th><th>Status</th><th>Notes</th></tr></thead>
        <tbody>{r.days.map(d => {
          const quiet = ['off', 'upcoming', 'not_employed', 'holiday'].includes(d.status);
          const notes = [d.holiday, d.leave_type && (d.status === 'leave' || d.leave_part) ? `${d.leave_type}${d.leave_part && d.leave_part < 1 ? ' (half day)' : ''}` : null,
            FLAG[d.flag], BREAK[d.break_state] && (d.break_state !== 'long' ? BREAK[d.break_state] : `Break ${d.long_break_min} min over`),
            d.break_count > 1 ? `${d.break_count} breaks` : null, d.manual ? `Corrected by HR${d.note ? `: ${d.note}` : ''}` : null,
            d.correction_waiting ? 'Correction request waiting' : null, d.overtime_status === 'pending' ? 'Overtime to approve' : null,
            d.worked_out ? 'Not recorded yet (worked out)' : null].filter(Boolean);
          return (
            <tr key={d.date} className={quiet ? 'quiet' : d.flag || d.break_state === 'long' || d.break_state === 'missing_in' ? 'warn' : ''}>
              <td><strong>{fmtDate(d.date)}</strong><small>{WEEKDAY[d.weekday]}</small></td>
              <td>{time(d.check_in) || (d.flag === 'missing_in' ? <em className="missing">missing</em> : '')}</td>
              <td>{time(d.break_out)}</td>
              <td>{time(d.break_in) || (d.break_state === 'missing_in' ? <em className="missing">missing</em> : '')}</td>
              <td>{time(d.check_out) || (d.flag === 'missing_out' ? <em className="missing">missing</em> : '')}</td>
              <td className="num">{d.break_out && d.break_in ? dur(d.break_min) : d.break_out ? <em className="missing">incomplete</em> : ''}</td>
              <td className="num">{d.worked_min ? hours(d.worked_min) : ''}</td>
              <td className="num">{d.late_min ? `${d.late_min} min` : ''}</td>
              <td><DayStatus s={d.status} /></td>
              <td className="notes">{notes.join(' · ')}</td>
            </tr>);
        })}</tbody>
        <tfoot><tr><td><strong>Month</strong></td><td colSpan={4}>{t.present_days} present · {num(t.absent_days)} absent · {num(t.leave_days)} leave</td>
          <td className="num">{dur(t.break_min)}</td><td className="num">{hours(t.worked_min)}</td><td className="num">{t.late_min ? `${t.late_min} min` : ''}</td><td colSpan={2}></td></tr></tfoot>
      </table></div>
      <p className="hint legend">
        Times are Ethiopian local time. Worked hours take the scheduled break off (or the actual time away, if longer).
        A break is counted only when both the break-out and the break-in were punched; an incomplete break is never counted as zero minutes.
        One punch in the middle of the day cannot be told apart from leaving early, so it appears as "went out, no return punched".
        Days off, public holidays and approved leave are never counted as absences. Original punches are kept unchanged; days corrected by HR are marked.
      </p>
    </Page>
  );
}
