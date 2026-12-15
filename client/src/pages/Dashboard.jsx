import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useLoad, usePrefs, Avatar, Chip, Icon, Empty, ErrorNote, nowMin, hours, minOf, onBreak, STATUS, FLAG_TEXT } from '../lib.jsx';
import { SERIES, WAITING, StackedDays, Arrivals, Legend, CountUp, Donut, Sparkline, WeekdayBars } from '../charts.jsx';
import { FixRecord } from './Team.jsx';

// The dashboard reads top to bottom in the order HR asked for: the analytics first (today's figures, today at
// a glance, trends, patterns), then the colour status board, then everyone's punches today, then what needs
// action. Every number comes from GET /dashboard/team.

const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WD = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const pct = (a, b) => b > 0 ? Math.round(a / b * 100) : null;
const SOURCE = { device: ['finger', 'Fingerprint'], phone: ['phone', 'Phone, in the office'], 'phone-field': ['phone', 'Phone, outside'], import: ['download', 'Imported'] };
const ALL_SERIES = [...SERIES, WAITING];

// One colour language for every status on this page (row stripe, board cell, chip, donut). Each status also has
// a short mark and its name, so colour is never the only clue.
export const LOOK = {
  present: { label: 'On time', mark: '✓', color: 'var(--s-present)' },
  extra: { label: 'Extra day', mark: '+', color: 'var(--s-present)' },
  late: { label: 'Late', mark: 'L', color: 'var(--s-late)' },
  half_day: { label: 'Half day', mark: '½', color: 'var(--s-late)' },
  break: { label: 'On break', mark: 'B', color: 'var(--s-break)' },
  not_in: { label: 'Not in yet', mark: '·', color: 'var(--s-none)' },
  absent: { label: 'Absent', mark: '✕', color: 'var(--s-absent)' },
  leave: { label: 'On leave', mark: 'V', color: 'var(--s-leave)' },
  holiday: { label: 'Holiday', mark: 'H', color: 'var(--s-leave)' },
  no_data: { label: 'Waiting for reader', mark: '?', color: 'var(--s-none)' },
  off: { label: 'Day off', mark: '', color: 'transparent' },
};
const vis = r => onBreak(r) ? 'break' : r.status;
const BOARD_LEGEND = ['present', 'late', 'half_day', 'absent', 'leave', 'holiday', 'no_data', 'off'];

// Table filters. "in" = arrived today (on time, late or on an extra day).
const FILTERS = [
  ['all', 'Everyone', () => true],
  ['in', 'In', r => ['present', 'late', 'half_day', 'extra'].includes(r.status)],
  ['break', 'On break', r => onBreak(r)],
  ['late', 'Late', r => ['late', 'half_day'].includes(r.status)],
  ['not_in', 'Not in yet', r => r.status === 'not_in'],
  ['absent', 'Absent', r => r.status === 'absent'],
  ['leave', 'On leave', r => r.status === 'leave'],
  ['waiting', 'Waiting for reader', r => r.status === 'no_data'],
  ['fix', 'Incomplete', r => !!r.flag],
  ['off', 'Day off', r => r.status === 'off' || r.status === 'holiday'],
];
const PAGE = 12;

function Kpi({ label, value, unit, sub, icon, tone, delta, goodWhenUp = true, to, spark }) {
  const body = <>
    <span className="top">{label}<span className="ic"><Icon name={icon} /></span></span>
    <span className="value"><CountUp value={value} />{unit && <small>{unit}</small>}</span>
    {spark ? <Sparkline values={spark} /> : <span className="spark-gap" />}
    <span className="sub">
      {delta != null && delta !== 0 && <span className={'delta ' + ((delta > 0) === goodWhenUp ? 'good' : 'bad')}>{delta > 0 ? '▲' : '▼'} {Math.abs(delta)}</span>}
      {delta === 0 && <span className="delta flat">● same</span>}
      {sub}
    </span>
  </>;
  return to ? <Link className={'stat kpi ' + tone} to={to}>{body}</Link> : <div className={'stat kpi ' + tone}>{body}</div>;
}

function Panel({ title, icon, action, className = '', children }) {
  return (
    <section className={'panel ' + className}>
      <header><h2><Icon name={icon} />{title}</h2>{action}</header>
      {children}
    </section>
  );
}

// One person's day on a time line: the shift window, the scheduled break, the late start, time in, time on break.
function DayLine({ r, shift }) {
  const { fmtTime, clock } = usePrefs();
  const from = shift.start_min - 60, to = shift.end_min + 60, span = to - from;
  const pos = m => Math.min(100, Math.max(0, (m - from) / span * 100));
  const seg = (a, b, cls, key) => a != null && b != null && b > a ? <i key={key} className={cls} style={{ left: pos(a) + '%', width: (pos(b) - pos(a)) + '%' }} /> : null;
  const now = nowMin(), ci = minOf(r.check_in), co = minOf(r.check_out), bo = minOf(r.break_out), bi = minOf(r.break_in);
  const end = co ?? now;
  const parts = [seg(shift.start_min, shift.end_min, 'win', 'w')];
  if (shift.break_start != null) parts.push(seg(shift.break_start, shift.break_end, 'sched-break', 'sb'));
  if (ci != null) {
    if (ci > shift.start_min && ['late', 'half_day'].includes(r.status)) parts.push(seg(shift.start_min, ci, 'lategap', 'lg'));
    if (bo != null) {
      parts.push(seg(ci, bo, 'work', 'w1'));
      if (bi != null) { parts.push(seg(bo, bi, 'brk', 'b')); parts.push(seg(bi, end, 'work' + (co ? '' : ' open'), 'w2')); }
      else if (onBreak(r)) parts.push(seg(bo, now, 'brk open', 'b'));
    } else parts.push(seg(ci, end, 'work' + (co ? '' : ' open'), 'w1'));
  }
  const nowMark = now > from && now < to && <i className="now" style={{ left: pos(now) + '%' }} />;
  const title = ci == null ? `Shift ${clock(shift.start_min)}–${clock(shift.end_min)}, no punch yet`
    : [`In ${fmtTime(r.check_in)}`, r.break_out && `break out ${fmtTime(r.break_out)}`, r.break_in && `break in ${fmtTime(r.break_in)}`, r.check_out ? `out ${fmtTime(r.check_out)}` : 'still in'].filter(Boolean).join(' · ');
  return <span className="dayline" title={title} aria-label={title}>{parts}{nowMark}</span>;
}

// Status board: every person × the last 14 days, one coloured square per day. The view HR scans for patterns.
const BOARD_PAGE = 15;
function StatusBoard({ people, board, from, to, onlyHr }) {
  const { fmtDate, fmtTime } = usePrefs();
  const [search, setSearch] = useState('');
  const [issues, setIssues] = useState(false);
  const [page, setPage] = useState(0);
  const dates = useMemo(() => {
    const out = []; let d = new Date(from + 'T00:00:00Z');
    while (out.length < 14) { out.push(d.toISOString().slice(0, 10)); d = new Date(d.getTime() + 864e5); }
    return out;
  }, [from]);
  const cells = useMemo(() => { const m = {}; for (const b of board) (m[b.employee_id] ||= {})[b.date] = b; return m; }, [board]);
  const rows = useMemo(() => {
    const s = search.trim().toLowerCase();
    return people.map(p => {
      const c = cells[p.employee_id] || {}, vals = Object.values(c);
      return { ...p, c, late: vals.filter(x => ['late', 'half_day'].includes(x.status)).length, absent: vals.filter(x => x.status === 'absent').length,
        flags: vals.filter(x => x.flag).length };
    }).filter(p => (!s || p.full_name.toLowerCase().includes(s) || String(p.employee_no).toLowerCase().includes(s) || (p.department || '').toLowerCase().includes(s))
      && (!issues || p.late || p.absent || p.flags));
  }, [people, cells, search, issues]);
  useEffect(() => setPage(0), [search, issues]);
  const pages = Math.max(1, Math.ceil(rows.length / BOARD_PAGE)), start = page * BOARD_PAGE;
  const tipOf = (p, date, x) => {
    const st = x ? (LOOK[x.status]?.label || STATUS[x.status] || x.status) : 'Nothing recorded';
    const times = x?.check_in ? ` · in ${fmtTime(x.check_in)}${x.break_out ? `, break ${fmtTime(x.break_out)}–${x.break_in ? fmtTime(x.break_in) : '?'}` : ''}${x.check_out ? `, out ${fmtTime(x.check_out)}` : ''}` : '';
    return `${p.full_name} · ${fmtDate(date)} · ${st}${x?.late_min ? ` (${x.late_min} min late)` : ''}${times}${x?.flag ? ` · ${FLAG_TEXT[x.flag] || x.flag}` : ''}`;
  };
  return (
    <Panel className="span-12" title="Status board, last 14 days" icon="grid"
      action={<input className="search" type="search" placeholder="Find a person, ID or department" value={search} onChange={e => setSearch(e.target.value)} aria-label="Find a person on the status board" />}>
      <div className="board-top">
        <div className="legend board-legend">{BOARD_LEGEND.map(k => <span key={k}><i className={'sq-key s-' + k}>{LOOK[k].mark}</i>{LOOK[k].label}</span>)}
          <span><i className="sq-key s-present flagged">✓</i>Needs fixing</span></div>
        <label className="check"><input type="checkbox" checked={issues} onChange={e => setIssues(e.target.checked)} /> Only people with late, absent or incomplete days</label>
      </div>
      {rows.length ? <div className="board-wrap"><table className="board">
        <thead><tr><th className="who-col">Employee</th>
          {dates.map(dt => { const wd = new Date(dt + 'T00:00:00Z').getUTCDay(); return <th key={dt} className={(dt === to ? 'today ' : '') + (wd === 0 ? 'sun' : '')} title={fmtDate(dt)}>
            <span>{WD[wd]}</span><b>{+dt.slice(8)}</b></th>; })}
          <th className="num">Late</th><th className="num">Absent</th></tr></thead>
        <tbody>{rows.slice(start, start + BOARD_PAGE).map(p => <tr key={p.employee_id}>
          <td className="who-col"><Link className="who" to={`/people/${p.employee_id}`}><Avatar name={p.full_name} /><div><strong>{p.full_name}</strong><small>{p.department || p.employee_no}</small></div></Link></td>
          {dates.map(dt => { const x = p.c[dt], k = x ? (dt === to && onBreak(x) ? 'break' : x.status) : 'off'; return <td key={dt} className={dt === to ? 'today' : ''}>
            <Link to={`/people/${p.employee_id}`} className={'sq s-' + k + (x?.flag ? ' flagged' : '')} title={tipOf(p, dt, x)} aria-label={tipOf(p, dt, x)}>{LOOK[k]?.mark ?? ''}</Link></td>; })}
          <td className="num">{p.late ? <b className="late-n">{p.late}</b> : <span className="soft">–</span>}</td>
          <td className="num">{p.absent ? <b className="absent-n">{p.absent}</b> : <span className="soft">–</span>}</td>
        </tr>)}</tbody>
      </table></div> : <Empty>{people.length ? 'Nobody matches.' : 'No staff to show yet.'}</Empty>}
      {pages > 1 && <div className="pager">
        <span className="soft">{start + 1}–{Math.min(start + BOARD_PAGE, rows.length)} of {rows.length}</span>
        <button className="quiet" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
        <button className="quiet" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Next</button>
      </div>}
      {onlyHr && <p className="hint board-note">Choose a square to open that person's page. A dot in the corner means the day is incomplete (for example no departure punched) and is listed in Exceptions.</p>}
    </Panel>
  );
}

// Everyone's punches today: check-in, break-out, break-in, check-out, hours, the day on a time line, status.
function TodayTable({ rows, date, user, shift, onChanged }) {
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
  // Hours: the worked time once someone has left; while they are still in, the time so far (breaks taken off).
  const soFar = r => {
    const start = minOf(r.check_in), end = onBreak(r) ? minOf(r.break_out) : nowMin();
    const away = r.break_out && r.break_in ? minOf(r.break_in) - minOf(r.break_out) : 0;
    return Math.max(0, end - start - away);
  };
  const worked = r => r.check_out && r.check_in ? hours(r.worked_min) + ' h'
    : r.check_in && !r.check_out && minOf(r.check_in) != null ? <span className="soft">{hours(soFar(r))} h so far</span> : '–';
  const t = (ts, cls = '') => ts ? <span className={'tm ' + cls}>{fmtTime(ts)}</span> : <span className="soft">–</span>;
  return (
    <Panel className="span-12" title="Today's punches" icon="users"
      action={<input className="search" type="search" placeholder="Find a person, ID or department" value={search} onChange={e => setSearch(e.target.value)} aria-label="Find a person" />}>
      <div className="filters" role="group" aria-label="Show">
        {FILTERS.filter(([k]) => k === 'all' || counts[k] > 0).map(([k, label]) =>
          <button key={k} className={filter === k ? 'on' : ''} aria-pressed={filter === k} onClick={() => setFilter(k)}>{label} <b>{counts[k]}</b></button>)}
      </div>
      {shown.length ? <div className="table-wrap flat"><table className="today-table">
        <thead><tr><th>Employee</th><th>Check-in</th><th>Break-out</th><th>Break-in</th><th>Check-out</th><th className="num">Hours</th>
          <th className="dl-col">Day <small className="soft">{shift && `(shift shaded)`}</small></th><th>Status</th><th>Source</th>{canFix && <th><span className="sr-only">Action</span></th>}</tr></thead>
        <tbody>{shown.slice(from, from + PAGE).map(r => { const [ic, src] = r.manual ? ['edit', 'Set by HR'] : SOURCE[r.source] || [null, '–']; const v = vis(r); return (
          <tr key={r.employee_id} className={'row-' + v}>
            <td><Link className="who" to={`/people/${r.employee_id}`}><Avatar name={r.full_name} /><div><strong>{r.full_name}</strong><small>{r.department || r.employee_no}</small></div></Link></td>
            <td className="num">{t(r.check_in, r.late_min > 0 ? 'is-late' : 'is-ok')}{r.late_min > 0 && <small className="late"> +{r.late_min} min</small>}</td>
            <td className="num">{t(r.break_out, 'is-break')}</td>
            <td className="num">{r.break_in ? t(r.break_in, r.long_break_min > 0 ? 'is-late' : 'is-ok') : onBreak(r) ? <span className="tag brk">On break</span> : <span className="soft">–</span>}
              {r.long_break_min > 0 && <small className="late"> +{r.long_break_min} min</small>}</td>
            <td className="num">{t(r.check_out)}</td>
            <td className="num">{worked(r)}</td>
            <td className="dl-col">{shift && <DayLine r={r} shift={shift} />}</td>
            <td><div className="st">{v === 'break' ? <span className="status status-break">On break</span> : <Chip status={r.status} />}{r.flag && <span className="tag warn">{FLAG_TEXT[r.flag] || r.flag}</span>}</div></td>
            <td className="src">{ic && <Icon name={ic} />}{src}</td>
            {canFix && <td className="act">{r.employee_id !== user.id && r.status !== 'off' && <button className="quiet" onClick={() => setFix(r)}>Fix</button>}</td>}
          </tr>); })}</tbody>
      </table></div> : <Empty>{rows.length ? 'Nobody matches.' : 'No staff to show yet.'}</Empty>}
      {pages > 1 && <div className="pager">
        <span className="soft">{from + 1}–{Math.min(from + PAGE, shown.length)} of {shown.length}</span>
        <button className="quiet" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
        <button className="quiet" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Next</button>
      </div>}
      {shift && <div className="legend dl-legend"><span><i className="dl-key work" />In</span><span><i className="dl-key brk" />On break</span>
        <span><i className="dl-key lategap" />Late start</span><span><i className="dl-key sched-break" />Scheduled break</span><span><i className="dl-key now" />Now</span></div>}
      {fix && <FixRecord record={{ ...fix, date }} onClose={() => setFix(null)} onDone={() => { setFix(null); onChanged(); }} />}
    </Panel>
  );
}

// Latest check-ins: each person once, at their latest punch in the last two days.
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
    return oldest ? [...hit].reverse() : hit;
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

export default function Dashboard({ user }) {
  const { fmtDate, fmtTime, fmtStamp, clock } = usePrefs();
  const [days, setDays] = useState(30);
  const [dept, setDept] = useState('');
  const [table, setTable] = useState(false);
  const [setup] = useLoad('/setup');
  const [d, reload, error] = useLoad(`/dashboard/team?days=${days}&department_id=${dept}`);
  const [updated, setUpdated] = useState(new Date());
  const refresh = () => { reload(); setUpdated(new Date()); };
  // Live: refresh every minute while the page is open.
  useEffect(() => { const id = setInterval(refresh, 60000); return () => clearInterval(id); }, [reload]);   // eslint-disable-line react-hooks/exhaustive-deps
  // Sparklines: the last 14 days whatever period is chosen, counted from the status board (days with no working
  // record, such as Sundays and holidays, are skipped like in the per-day chart).
  const spark = useMemo(() => {
    const by = {};
    for (const b of d?.board || []) {
      if (b.status === 'holiday' || b.status === 'off') continue;
      const x = by[b.date] ||= { present: 0, late: 0, absent: 0, leave: 0 };
      if (['present', 'extra'].includes(b.status)) x.present++; else if (['late', 'half_day'].includes(b.status)) x.late++;
      else if (b.status === 'absent') x.absent++; else if (b.status === 'leave') x.leave++;
    }
    return Object.keys(by).sort().map(k => by[k]);
  }, [d]);
  if (error) return <section className="page wide"><ErrorNote>{error}</ErrorNote></section>;
  if (!d) return <section className="page wide"><div className="skeleton" /></section>;

  const t = d.today, prev = d.previous, hr = ['hr', 'admin'].includes(user.role);
  const rows = d.today_rows;
  const count = f => rows.filter(f).length;
  const onTime = count(r => ['present', 'extra'].includes(r.status) && !onBreak(r)), breakNow = count(onBreak);
  const arrived = t.present + t.late, expected = t.present + t.late + t.absent + t.not_in + (t.waiting || 0);
  const prevArrived = prev ? prev.present + prev.late : null;
  const sum = k => d.trend.reduce((n, r) => n + (r[k] || 0), 0);
  const last = k => spark.map(r => typeof k === 'function' ? k(r) : r[k] || 0);
  const hour = Math.floor(nowMin() / 60);
  const md = iso => `${+iso.slice(8)} ${EN_MONTHS[+iso.slice(5, 7) - 1]}`;
  const w = d.watch;
  const otherFlags = w.exceptions - w.missing_in - w.missing_out;
  const series = sum('waiting') > 0 ? ALL_SERIES : SERIES;
  // The reader is behind when its last contact is more than two hours ago: the latest days are not final yet.
  const readerBehind = d.coverage && Date.now() - new Date(d.coverage).getTime() > 2 * 3600e3;
  const watch = [
    { n: w.missing_in, icon: 'alert', tone: 'gold', label: 'No arrival recorded', to: '/exceptions?flag=missing_in' },
    { n: w.missing_out, icon: 'alert', tone: 'gold', label: 'No departure recorded', to: '/exceptions?flag=missing_out' },
    { n: otherFlags, icon: 'alert', tone: 'gold', label: 'Other exceptions to review (breaks, unusual days, conflicts)', to: '/exceptions?flag=other' },
    { n: w.corrections, icon: 'edit', tone: 'blue', label: 'Attendance corrections waiting', to: '/approvals' },
    { n: w.requests, icon: 'check', tone: 'blue', label: 'Leave, permission and overtime requests waiting', to: '/approvals' },
    { n: w.devices, icon: 'finger', tone: 'red', label: 'Fingerprint reader problems', to: '/settings?tab=Devices', hr: true },
    { n: w.probation_due, icon: 'id', tone: 'gold', label: 'Probations ending or overdue', to: '/employees', hr: true },
    { n: w.absent_streak, icon: 'alert', tone: 'red', label: 'Absent several days in a row', to: '/employees', hr: true },
  ].filter(x => !x.hr || hr);
  const rate = c => pct(c.arrived, c.expected);
  const cmp = [['Last 7 days', d.compare.week, 'the 7 days before', d.compare.prev_week], ['This month', d.compare.month, 'same days last month', d.compare.prev_month]];
  // Today at a glance: everyone expected today, by where they are now.
  const glance = [
    { key: 'present', value: onTime }, { key: 'late', value: count(r => ['late', 'half_day'].includes(r.status) && !onBreak(r)) },
    { key: 'break', value: breakNow }, { key: 'not_in', value: t.not_in }, { key: 'absent', value: t.absent },
    { key: 'leave', value: t.leave }, { key: 'no_data', value: t.waiting || 0 },
  ].map(x => ({ ...x, label: LOOK[x.key].label, color: LOOK[x.key].color }));
  const glanceTotal = glance.reduce((n, x) => n + x.value, 0);
  const lateAvg = (() => { const l = rows.filter(r => r.late_min > 0); return l.length ? Math.round(l.reduce((n, r) => n + r.late_min, 0) / l.length) : null; })();

  return (
    <section className="page wide dash">
      {/* 1. Header */}
      <div className="greet">
        <div>
          <p className="eyebrow"><span className={'live' + (readerBehind ? ' stale' : '')} />{readerBehind ? 'Reader behind' : 'Live'} · updated {fmtTime(updated)}</p>
          <h1>{hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'}, {user.full_name.split(/\s+/)[0]}</h1>
          <p className="hint">{fmtDate(d.to)} · {d.employees} staff{dept ? ' in this department' : ''} · {expected + t.leave} expected today · shift {clock(d.shift.start_min)}–{clock(d.shift.end_min)}</p>
        </div>
        <div className="actions">
          <select value={dept} onChange={e => setDept(e.target.value)} aria-label="Department">
            <option value="">All departments</option>{setup?.departments.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
          <div className="seg" role="group" aria-label="Period">
            {[7, 30, 90].map(n => <button key={n} className={days === n ? 'on' : ''} onClick={() => setDays(n)}>{n} days</button>)}
          </div>
          <button className="quiet" onClick={refresh} title="Refresh now"><Icon name="refresh" /> Refresh</button>
        </div>
      </div>

      {readerBehind && <div className="reader-banner" role="status">
        <span className="ic"><Icon name="finger" /></span>
        <div className="grow"><strong>The fingerprint reader last sent punches {fmtStamp(d.coverage)}.</strong>
          <span>Punches made since then have not reached the system yet. Those days show as <em>Waiting for reader</em>, not absent, and fill in by themselves once the reader is connected again.</span></div>
        {hr && <Link className="button quiet" to="/settings?tab=Devices">Check the reader <Icon name="arrow" /></Link>}
      </div>}

      {/* 2. Today's figures, each with its last 14 days */}
      <div className="stats kpis eight">
        <Kpi label="In today" value={arrived} unit={`/ ${expected}`} icon="check" tone="green" to="/team" spark={last(r => r.present + r.late)}
          delta={prevArrived == null ? null : arrived - prevArrived} sub="vs last working day" />
        <Kpi label="On time" value={t.present} icon="check" tone="green" to="/team" spark={last('present')} sub={arrived ? `${pct(t.present, arrived)}% of arrivals` : 'No arrivals yet'} />
        <Kpi label="Late" value={t.late} icon="clock" tone="gold" to="/team" goodWhenUp={false} spark={last('late')}
          delta={prev ? t.late - prev.late : null} sub={lateAvg ? `${lateAvg} min on average` : 'vs last working day'} />
        <Kpi label="On break" value={breakNow} icon="hourglass" tone="mint" to="/team" sub="Out now, back later" />
        <Kpi label="Not in yet" value={t.not_in} icon="hourglass" tone="" to="/team" sub="Expected, no punch so far" />
        <Kpi label="Absent" value={t.absent} icon="alert" tone="red" to="/team" goodWhenUp={false} spark={last('absent')} sub="Working day over, no punch" />
        <Kpi label="On leave" value={t.leave} icon="plane" tone="blue" to="/leave-calendar" spark={last('leave')} sub="Approved leave today" />
        <Kpi label="To fix" value={w.exceptions} icon="edit" tone="gold" to="/exceptions" sub="Incomplete days, last 60 days" />
      </div>

      <div className="dash-grid">
        {/* 3. Analytics */}
        <Panel className="span-4" title="Today at a glance" icon="users">
          <div className="today-split">
            <Donut parts={glance} center={`${pct(arrived, expected) ?? 0}%`} sub="came in" />
            <ul className="breakdown">{glance.filter(x => x.value > 0 || ['present', 'late', 'absent'].includes(x.key)).map(x =>
              <li key={x.key}><i className={x.key === 'no_data' ? 'hatched' : ''} style={{ background: x.color }} />{x.label}<b>{x.value}</b></li>)}</ul>
          </div>
          {!glanceTotal && <p className="hint">Nobody is expected today.</p>}
        </Panel>
        <Panel className="span-8" title={`Attendance per day, last ${days} days`} icon="chart"
          action={<button className="quiet" onClick={() => setTable(!table)}>{table ? 'Show chart' : 'Show table'}</button>}>
          <Legend items={series.map(s => ({ ...s, value: sum(s.key) }))} />
          {!d.trend.length ? <Empty>No attendance recorded in this period yet.</Empty>
            : table ? <div className="table-wrap flat"><table>
                <thead><tr><th>Date</th>{series.map(s => <th key={s.key} className="num">{s.label}</th>)}<th className="num">Rate</th></tr></thead>
                <tbody>{[...d.trend].reverse().map(r => <tr key={r.date}><td>{fmtDate(r.date)}</td>{series.map(s => <td key={s.key} className="num">{r[s.key] || 0}</td>)}
                  <td className="num">{pct(r.present + r.late, r.present + r.late + r.absent) ?? '–'}{pct(r.present + r.late, r.present + r.late + r.absent) != null && '%'}</td></tr>)}</tbody></table></div>
            : <StackedDays data={d.trend} series={series} fmtLabel={md} fmtFull={fmtDate} />}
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

        <Panel className="span-4" title="Attendance rate" icon="trend">
          <p className="hint">Share of expected working days on which people came in. Days still waiting for reader data are left out.</p>
          <ul className="compare">{cmp.map(([label, now, than, before]) => { const a = rate(now), b = rate(before); return (
            <li key={label}><span className="grow"><strong>{label}</strong><small>{now.arrived} of {now.expected} days · {than}: {b ?? '–'}{b != null && '%'}</small></span>
              <b>{a ?? '–'}{a != null && '%'}</b>
              {a != null && b != null && a !== b && <span className={'delta ' + (a > b ? 'good' : 'bad')}>{a > b ? '▲' : '▼'} {Math.abs(a - b)}</span>}</li>); })}</ul>
        </Panel>
        <Panel className="span-8" title={`By day of the week, last ${days} days`} icon="calendar">
          <Legend items={series} />
          {d.trend.length ? <WeekdayBars data={d.trend} series={series} /> : <Empty>No attendance recorded in this period yet.</Empty>}
        </Panel>

        {/* 4. Colour status board */}
        <StatusBoard people={rows} board={d.board || []} from={d.board_from || d.to} to={d.to} onlyHr={hr} />

        {/* 5. Today's punches */}
        <TodayTable rows={rows} date={d.to} user={user} shift={d.shift} onChanged={refresh} />

        {/* 6. Needs attention · Latest check-ins */}
        <Panel className="span-6" title="Needs attention" icon="bell">
          <ul className="watch">{watch.map(x => <li key={x.label}>
            <Link to={x.to} className={x.n ? '' : 'calm'}><span className={'ic ' + (x.n ? x.tone : '')}><Icon name={x.n ? x.icon : 'check'} /></span>
              <span className="grow">{x.label}</span><b>{x.n}</b><span className="chev">›</span></Link></li>)}</ul>
        </Panel>
        <LatestCheckins rows={d.recent} today={d.to} />

        {/* 7. Departments */}
        <Panel className="span-12" title={`Departments, last ${days} days`} icon="id" action={<Link className="button quiet" to="/reports">Full report <Icon name="arrow" /></Link>}>
          {d.departments.length ? <div className="table-wrap flat"><table className="dept">
            <thead><tr><th>Department</th><th className="num">Staff</th><th className="num">Days in</th><th className="num">Late days</th><th className="num">Absent days</th><th className="num">Leave days</th><th>Attendance</th></tr></thead>
            <tbody>{d.departments.map(x => { const r = pct(x.present + x.late, x.present + x.late + x.absent); return (
              <tr key={x.id ?? 'none'}><td><strong>{x.name}</strong></td><td className="num">{x.people}</td><td className="num">{x.present + x.late}</td><td className="num">{x.late || '–'}</td><td className="num">{x.absent || '–'}</td><td className="num">{x.leave || '–'}</td>
                <td><div className="rate"><div className="bar" title={`${x.present + x.late} of ${x.present + x.late + x.absent} expected days`}>
                  <i style={{ width: `${r ?? 0}%`, background: r == null ? undefined : r >= 85 ? 'var(--s-present)' : r >= 60 ? 'var(--s-late)' : 'var(--s-absent)' }} /></div><b>{r ?? '–'}{r != null && '%'}</b></div></td></tr>); })}</tbody>
          </table></div> : <Empty>No departments with attendance yet.</Empty>}
          {d.departments.some(x => x.id == null) && hr && <p className="hint dept-note">Staff without a department are grouped under “No department”. Give each person a department in Employees.</p>}
        </Panel>
      </div>
    </section>
  );
}
