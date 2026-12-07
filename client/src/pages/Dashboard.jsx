import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLoad, usePrefs, Avatar, Chip, Icon, Empty, ErrorNote, nowMin, hours, minOf, breakText, onBreak } from '../lib.jsx';
import { SERIES, StackedDays, Arrivals, Legend, CountUp } from '../charts.jsx';
import { FixRecord } from './Team.jsx';

// The dashboard reads top to bottom in the order a manager works: today's figures, who is where,
// what needs action, what just happened, then trends. Every number comes from GET /dashboard/team.

const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pct = (a, b) => b > 0 ? Math.round(a / b * 100) : null;
const SOURCE = { device: ['finger', 'Fingerprint'], phone: ['phone', 'Phone, in the office'], 'phone-field': ['phone', 'Phone, outside'], import: ['download', 'Imported'] };
const FLAG = { missing_in: 'No arrival recorded', missing_out: 'No departure recorded', unscheduled: 'Not a working day', field: 'Recorded outside the office' };
// Table filters. "in" = arrived today (on time, late or on an extra day).
const FILTERS = [
  ['all', 'Everyone', () => true],
  ['in', 'In', r => ['present', 'late', 'half_day', 'extra'].includes(r.status)],
  ['break', 'On break', r => onBreak(r)],
  ['late', 'Late', r => ['late', 'half_day'].includes(r.status)],
  ['not_in', 'Not in yet', r => r.status === 'not_in'],
  ['absent', 'Absent', r => r.status === 'absent'],
  ['leave', 'On leave', r => r.status === 'leave'],
  ['fix', 'Incomplete', r => !!r.flag],
  ['off', 'Day off', r => r.status === 'off' || r.status === 'holiday'],
];
const PAGE = 12;

function Kpi({ label, value, unit, sub, icon, tone, delta, goodWhenUp = true, to }) {
  const body = <>
    <span className="top">{label}<span className="ic"><Icon name={icon} /></span></span>
    <span className="value"><CountUp value={value} />{unit && <small>{unit}</small>}</span>
    <span className="sub">
      {delta != null && delta !== 0 && <span className={'delta ' + ((delta > 0) === goodWhenUp ? 'good' : 'bad')}>{delta > 0 ? '▲' : '▼'} {Math.abs(delta)}</span>}
      {delta === 0 && <span className="delta flat">● same</span>}
      {sub}
    </span>
  </>;
  return to ? <Link className={'stat kpi ' + tone} to={to}>{body}</Link> : <div className={'stat kpi ' + tone}>{body}</div>;
}

// Latest check-ins: each person once, at their latest punch in the last two days. Search by name, number or
// department; newest or oldest first; a few at a time. Choosing a person opens their page.
const FEED_PAGE = 8;
function LatestCheckins({ rows, today }) {
  const { fmtDate, fmtTime } = usePrefs();
  const [search, setSearch] = useState('');
  const [oldest, setOldest] = useState(false);
  const [shown, setShown] = useState(FEED_PAGE);
  useEffect(() => setShown(FEED_PAGE), [search, oldest]);
  const list = useMemo(() => {
    const s = search.trim().toLowerCase();
    const hit = rows.filter(r => !s || r.full_name.toLowerCase().includes(s) || String(r.employee_no || '').toLowerCase().includes(s) || (r.department || '').toLowerCase().includes(s));
    return oldest ? [...hit].reverse() : hit;          // the server sends newest first
  }, [rows, search, oldest]);
  return (
    <Panel className="span-6" title="Latest check-ins" icon="finger"
      action={<button className="quiet" onClick={() => setOldest(!oldest)} aria-label="Change the order">{oldest ? 'Oldest first' : 'Newest first'} ⇅</button>}>
      {rows.length > 0 && <input type="search" className="feed-search" placeholder="Search by name, number or department" value={search}
        onChange={e => setSearch(e.target.value)} aria-label="Search latest check-ins" />}
      {list.length ? <>
        <ul className="feed">{list.slice(0, shown).map(r => { const [ic, src] = SOURCE[r.source] || ['finger', r.source]; return (
          <li key={r.id}><Link className="feed-link" to={`/people/${r.employee_id}`}><Avatar name={r.full_name} />
            <div className="grow"><strong>{r.full_name}</strong><small><Icon name={ic} />{r.device || src}{r.department && ` · ${r.department}`}</small></div>
            <div className="side"><span className="time">{fmtDate(r.punched_at) === fmtDate(today) ? '' : fmtDate(r.punched_at) + ' '}{fmtTime(r.punched_at)}</span>{r.status && <Chip status={r.status} />}</div></Link></li>); })}</ul>
        <p className="feed-foot"><small className="soft">{Math.min(shown, list.length)} of {list.length} {list.length === 1 ? 'person' : 'people'}</small>
          {shown < list.length && <button className="quiet" onClick={() => setShown(shown + FEED_PAGE)}>Show more</button>}</p>
      </> : <p className="hint">{rows.length ? 'Nobody matches that search.' : 'No one has checked in in the last two days.'}</p>}
    </Panel>
  );
}

function Panel({ title, icon, action, className = '', children }) {
  return (
    <section className={'panel ' + className}>
      <header><h2><Icon name={icon} />{title}</h2>{action}</header>
      {children}
    </section>
  );
}

// Everyone's attendance today, with search, a status filter and pages.
function TodayTable({ rows, date, user, onChanged }) {
  const { fmtTime } = usePrefs();
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const [fix, setFix] = useState(null);
  const canFix = ['hr', 'admin'].includes(user.role);
  const counts = useMemo(() => Object.fromEntries(FILTERS.map(([k, , f]) => [k, rows.filter(f).length])), [rows]);
  const shown = useMemo(() => {
    const test = FILTERS.find(f => f[0] === filter)[2], s = search.trim().toLowerCase();
    return rows.filter(r => test(r) && (!s || r.full_name.toLowerCase().includes(s) || String(r.employee_no).toLowerCase().includes(s) || (r.department || '').toLowerCase().includes(s)));
  }, [rows, filter, search]);
  useEffect(() => setPage(0), [filter, search]);
  const pages = Math.max(1, Math.ceil(shown.length / PAGE)), from = page * PAGE;
  // Hours: the worked time once someone has left; while they are still in, the time so far.
  // Time on a break does not count: stop at the break while they are out, take it off once they are back.
  const soFar = r => {
    const start = minOf(r.check_in), end = onBreak(r) ? minOf(r.break_out) : nowMin();
    const away = r.break_out && r.break_in ? minOf(r.break_in) - minOf(r.break_out) : 0;
    return Math.max(0, end - start - away);
  };
  const worked = r => r.check_out && r.check_in ? hours(r.worked_min) + ' h'
    : r.check_in && !r.check_out && minOf(r.check_in) != null ? <span className="soft">{hours(soFar(r))} h so far</span> : '–';
  return (
    <Panel className="span-12" title="Today's attendance" icon="users"
      action={<input className="search" type="search" placeholder="Find a person, ID or department" value={search} onChange={e => setSearch(e.target.value)} aria-label="Find a person" />}>
      <div className="filters" role="group" aria-label="Show">
        {FILTERS.filter(([k]) => k === 'all' || counts[k] > 0).map(([k, label]) =>
          <button key={k} className={filter === k ? 'on' : ''} aria-pressed={filter === k} onClick={() => setFilter(k)}>{label} <b>{counts[k]}</b></button>)}
      </div>
      {shown.length ? <div className="table-wrap flat"><table className="today-table">
        <thead><tr><th>Employee</th><th>Department</th><th>In</th><th>Break</th><th>Out</th><th className="num">Hours</th><th>Status</th><th>Source</th>{canFix && <th><span className="sr-only">Action</span></th>}</tr></thead>
        <tbody>{shown.slice(from, from + PAGE).map(r => { const [ic, src] = r.manual ? ['edit', 'Set by HR'] : SOURCE[r.source] || [null, '–']; return (
          <tr key={r.employee_id}>
            <td><Link className="who" to={`/people/${r.employee_id}`}><Avatar name={r.full_name} /><div><strong>{r.full_name}</strong><small>{r.employee_no}</small></div></Link></td>
            <td>{r.department || <span className="soft">None</span>}</td>
            <td className="num">{r.check_in ? fmtTime(r.check_in) : '–'}{r.late_min > 0 && <small className="late"> +{r.late_min} min</small>}</td>
            <td className="num">{r.break_out ? (r.break_in ? `${fmtTime(r.break_out)}–${fmtTime(r.break_in)}` : onBreak(r) ? <span className="tag">On break since {fmtTime(r.break_out)}</span> : `out ${fmtTime(r.break_out)}`) : '–'}
              {r.long_break_min > 0 && <small className="late"> +{r.long_break_min} min</small>}</td>
            <td className="num">{r.check_out ? fmtTime(r.check_out) : '–'}</td>
            <td className="num">{worked(r)}</td>
            <td><div className="st"><Chip status={r.status} />{r.flag && <span className="tag warn">{FLAG[r.flag] || r.flag}</span>}</div></td>
            <td className="src">{ic && <Icon name={ic} />}{src}</td>
            {canFix && <td className="act">{r.employee_id !== user.id && r.status !== 'off' && <button className="quiet" onClick={() => setFix(r)}>Fix</button>}</td>}
          </tr>); })}</tbody>
      </table></div> : <Empty>{rows.length ? 'Nobody matches.' : 'No staff to show yet.'}</Empty>}
      {pages > 1 && <div className="pager">
        <span className="soft">{from + 1}–{Math.min(from + PAGE, shown.length)} of {shown.length}</span>
        <button className="quiet" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
        <button className="quiet" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Next</button>
      </div>}
      {fix && <FixRecord record={{ ...fix, date }} onClose={() => setFix(null)} onDone={() => { setFix(null); onChanged(); }} />}
    </Panel>
  );
}

export default function Dashboard({ user }) {
  const { fmtDate, fmtTime, clock } = usePrefs();
  const [days, setDays] = useState(30);
  const [dept, setDept] = useState('');
  const [table, setTable] = useState(false);
  const [setup] = useLoad('/setup');
  const [d, reload, error] = useLoad(`/dashboard/team?days=${days}&department_id=${dept}`);
  const [updated, setUpdated] = useState(new Date());
  const refresh = () => { reload(); setUpdated(new Date()); };
  // Live: refresh every minute while the page is open.
  useEffect(() => { const id = setInterval(refresh, 60000); return () => clearInterval(id); }, [reload]);   // eslint-disable-line react-hooks/exhaustive-deps
  if (error) return <section className="page wide"><ErrorNote>{error}</ErrorNote></section>;
  if (!d) return <section className="page wide"><div className="skeleton" /></section>;

  const t = d.today, prev = d.previous, hr = ['hr', 'admin'].includes(user.role);
  const arrived = t.present + t.late, expected = t.present + t.late + t.absent + t.not_in;
  const prevArrived = prev ? prev.present + prev.late : null;
  const sum = k => d.trend.reduce((n, r) => n + r[k], 0);
  const hour = Math.floor(nowMin() / 60);
  const md = iso => `${+iso.slice(8)} ${EN_MONTHS[+iso.slice(5, 7) - 1]}`;
  const w = d.watch;
  const otherFlags = w.exceptions - w.missing_in - w.missing_out;
  const watch = [
    { n: w.missing_in, icon: 'alert', tone: 'gold', label: 'No arrival recorded', to: '/exceptions?flag=missing_in' },
    { n: w.missing_out, icon: 'alert', tone: 'gold', label: 'No departure recorded', to: '/exceptions?flag=missing_out' },
    { n: otherFlags, icon: 'alert', tone: 'gold', label: 'Other days to check (day off, outside the office)', to: '/exceptions?flag=other' },
    { n: w.corrections, icon: 'edit', tone: 'blue', label: 'Attendance corrections waiting', to: '/approvals' },
    { n: w.requests, icon: 'check', tone: 'blue', label: 'Leave, permission and overtime requests waiting', to: '/approvals' },
    { n: w.devices, icon: 'finger', tone: 'red', label: 'Fingerprint reader problems', to: '/settings?tab=Devices', hr: true },
    { n: w.probation_due, icon: 'id', tone: 'gold', label: 'Probations ending or overdue', to: '/employees', hr: true },
    { n: w.absent_streak, icon: 'alert', tone: 'red', label: 'Absent several days in a row', to: '/employees', hr: true },
  ].filter(x => !x.hr || hr);
  const rate = c => pct(c.arrived, c.expected);
  const cmp = [['Last 7 days', d.compare.week, 'the 7 days before', d.compare.prev_week], ['This month', d.compare.month, 'same days last month', d.compare.prev_month]];

  return (
    <section className="page wide dash">
      {/* 1. Header */}
      <div className="greet">
        <div>
          <p className="eyebrow"><span className="live" />Live · updated {fmtTime(updated)}</p>
          <h1>{hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'}, {user.full_name.split(/\s+/)[0]}</h1>
          <p className="hint">{fmtDate(d.to)} · {d.employees} staff{dept ? ' in this department' : ''} · {expected + t.leave} expected today</p>
        </div>
        <div className="actions">
          <select value={dept} onChange={e => setDept(e.target.value)} aria-label="Department">
            <option value="">All departments</option>{setup?.departments.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
          <button className="quiet" onClick={refresh} title="Refresh now"><Icon name="refresh" /> Refresh</button>
        </div>
      </div>

      {/* 2. Today's figures */}
      <div className="stats kpis six">
        <Kpi label="In today" value={arrived} unit={`/ ${expected}`} icon="check" tone="green" to="/team"
          delta={prevArrived == null ? null : arrived - prevArrived} sub="vs last working day" />
        <Kpi label="Late" value={t.late} icon="clock" tone="gold" to="/team" goodWhenUp={false}
          delta={prev ? t.late - prev.late : null} sub="vs last working day" />
        <Kpi label="Not in yet" value={t.not_in} icon="hourglass" tone="" to="/team" sub="Expected, no punch so far" />
        <Kpi label="Absent" value={t.absent} icon="alert" tone="red" to="/team" goodWhenUp={false} sub="Working day over, no punch" />
        <Kpi label="On leave" value={t.leave} icon="plane" tone="blue" to="/leave-calendar" sub="Approved leave today" />
        <Kpi label="To fix" value={w.exceptions} icon="edit" tone="gold" to="/exceptions" sub="Incomplete days, last 60 days" />
      </div>

      <div className="dash-grid">
        {/* 3. Who is where */}
        <TodayTable rows={d.today_rows} date={d.to} user={user} onChanged={refresh} />

        {/* 4. Needs attention · 5. Latest check-ins */}
        <Panel className="span-6" title="Needs attention" icon="bell">
          <ul className="watch">{watch.map(x => <li key={x.label}>
            <Link to={x.to} className={x.n ? '' : 'calm'}><span className={'ic ' + (x.n ? x.tone : '')}><Icon name={x.n ? x.icon : 'check'} /></span>
              <span className="grow">{x.label}</span><b>{x.n}</b><span className="chev">›</span></Link></li>)}</ul>
        </Panel>
        <LatestCheckins rows={d.recent} today={d.to} />

        {/* 6. Trends */}
        <div className="span-12 section-head">
          <h2>Trends</h2>
          <div className="seg" role="group" aria-label="Period">
            {[7, 30, 90].map(n => <button key={n} className={days === n ? 'on' : ''} onClick={() => setDays(n)}>{n} days</button>)}
          </div>
        </div>
        <Panel className="span-8" title={`Attendance per day, last ${days} days`} icon="chart"
          action={<button className="quiet" onClick={() => setTable(!table)}>{table ? 'Show chart' : 'Show table'}</button>}>
          <Legend items={SERIES.map(s => ({ ...s, value: sum(s.key) }))} />
          {!d.trend.length ? <Empty>No attendance recorded in this period yet.</Empty>
            : table ? <div className="table-wrap flat"><table>
                <thead><tr><th>Date</th>{SERIES.map(s => <th key={s.key} className="num">{s.label}</th>)}<th className="num">Rate</th></tr></thead>
                <tbody>{[...d.trend].reverse().map(r => <tr key={r.date}><td>{fmtDate(r.date)}</td>{SERIES.map(s => <td key={s.key} className="num">{r[s.key]}</td>)}
                  <td className="num">{pct(r.present + r.late, r.present + r.late + r.absent) ?? '–'}%</td></tr>)}</tbody></table></div>
            : <StackedDays data={d.trend} fmtLabel={md} fmtFull={fmtDate} />}
        </Panel>
        <Panel className="span-4" title="Attendance rate" icon="trend">
          <p className="hint">Share of expected working days on which people came in.</p>
          <ul className="compare">{cmp.map(([label, now, than, before]) => { const a = rate(now), b = rate(before); return (
            <li key={label}><span className="grow"><strong>{label}</strong><small>{now.arrived} of {now.expected} days · {than}: {b ?? '–'}{b != null && '%'}</small></span>
              <b>{a ?? '–'}{a != null && '%'}</b>
              {a != null && b != null && a !== b && <span className={'delta ' + (a > b ? 'good' : 'bad')}>{a > b ? '▲' : '▼'} {Math.abs(a - b)}</span>}</li>); })}</ul>
        </Panel>
        <Panel className="span-7" title={`Arrival times, last ${days} days`} icon="clock">
          {d.arrivals.length ? <Arrivals bins={d.arrivals} lateAfter={d.shift_start + d.grace_min} clock={clock} />
            : <Empty>No arrivals recorded in this period yet.</Empty>}
        </Panel>
        <Panel className="span-5" title={`Most often late, last ${days} days`} icon="clock">
          {d.late_leaders.length ? <ol className="leaders">{d.late_leaders.map((p, i) => <li key={p.id}>
            <span className="rank">{i + 1}</span><Avatar name={p.full_name} /><div className="grow"><Link to={`/people/${p.id}`}><strong>{p.full_name}</strong></Link><small>{p.department || 'No department'}</small></div>
            <div className="side"><b>{p.times}×</b><small>{Math.round(p.minutes / p.times)} min on average</small></div></li>)}</ol>
            : <p className="hint">Nobody was late in this period.</p>}
        </Panel>

        {/* 7. Departments */}
        <Panel className="span-12" title={`Departments, last ${days} days`} icon="id" action={<Link className="button quiet" to="/reports">Full report <Icon name="arrow" /></Link>}>
          {d.departments.length ? <div className="table-wrap flat"><table className="dept">
            <thead><tr><th>Department</th><th className="num">Staff</th><th className="num">Days in</th><th className="num">Late days</th><th className="num">Absent days</th><th className="num">Leave days</th><th>Attendance</th></tr></thead>
            <tbody>{d.departments.map(x => { const r = pct(x.present + x.late, x.present + x.late + x.absent); return (
              <tr key={x.id ?? 'none'}><td><strong>{x.name}</strong></td><td className="num">{x.people}</td><td className="num">{x.present + x.late}</td><td className="num">{x.late || '–'}</td><td className="num">{x.absent || '–'}</td><td className="num">{x.leave || '–'}</td>
                <td><div className="rate"><div className="bar" title={`${x.present + x.late} of ${x.present + x.late + x.absent} expected days`}>
                  <i style={{ width: `${r ?? 0}%` }} /></div><b>{r ?? '–'}{r != null && '%'}</b></div></td></tr>); })}</tbody>
          </table></div> : <Empty>No departments with attendance yet.</Empty>}
          {d.departments.some(x => x.id == null) && hr && <p className="hint dept-note">Staff without a department are grouped under “No department”. Give each person a department in Employees.</p>}
        </Panel>
      </div>
    </section>
  );
}
