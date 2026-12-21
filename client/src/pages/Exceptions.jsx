import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, useLoad, usePrefs, Page, Drawer, ErrorNote, Empty, useAction, todayISO, minToHHMM, hours, Chip, fold } from '../lib.jsx';
import { FixRecord } from './Team.jsx';

// Exceptions: attendance days that need HR's attention, one row per problem.
// Nothing on this page changes a record by itself: HR corrects a day with verified times, accepts a record
// as it is, or marks a problem under review. Reader problems are shown once per reader, never as a list of
// employee "mistakes", and the days a reader holds back wait under it until its data arrives.

const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const CATEGORY = { missing: 'Missing check-in or check-out', break: 'Missing break punches', conflict: 'Duplicate or conflicting punches', unusual: 'Unusual records' };
const KIND = {
  missing_in: 'Missing check-in', missing_out: 'Missing check-out', missing_break_out: 'Missing break-out', missing_break_in: 'Missing break-in',
  missing_break: 'No break punches', conflicting_punches: 'Conflicting punches', unscheduled: 'Worked on a non-working day',
  field: 'Checked in outside the office', long_day: 'Unusually long day', short_day: 'Unusually short day', night_punch: 'Punch at night',
};
const CATEGORY_OF = { missing_in: 'missing', missing_out: 'missing', missing_break_out: 'break', missing_break_in: 'break', missing_break: 'break', conflicting_punches: 'conflict' };
const catOf = kind => CATEGORY_OF[kind] || 'unusual';
const NEEDS_TIME = ['missing_in', 'missing_out'];
const MISSING = { check_in: 'Check-in', check_out: 'Check-out', break_out: 'Break-out', break_in: 'Break-in' };
const STATE = { pending: 'Unresolved', under_review: 'Under review', held: 'Waiting for reader data', resolved: 'Resolved' };
const RESOLUTION = { corrected: 'Corrected with verified times', correction_approved: 'Correction request approved', accepted: 'Accepted as recorded',
  cleared: 'Cleared: the punches on record complete the day', legacy_working_day_time: 'End of working day used (old bulk action)' };
const TABS = [['open', 'Unresolved'], ['review', 'Under review'], ['resolved', 'Resolved']];
const PAGE = 50;
const isHr = user => ['hr', 'admin'].includes(user?.role);
// An IT admin reads exceptions like HR but does not settle them (the server refuses it too).
const canSettle = user => ['supervisor', 'hr', 'admin'].includes(user?.role);

export const sourceText = s => {
  const [src, device] = String(s || '').split('|');
  const base = src === 'device' ? 'Reader' : src === 'phone' ? 'Phone' : src === 'phone-field' ? 'Phone, outside the office' : src === 'import' ? 'File import' : src || '';
  return device ? `${base} · ${device}` : base;
};
const dur = m => m == null ? '' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;

// The problem in one plain sentence, from what was recorded and what was expected.
function sentence(x, fmtTime) {
  const e = x.expected, t = fmtTime, d = x.detail || {};
  switch (x.kind) {
    case 'missing_out': return x.break_out && !x.break_in
      ? `Arrived ${t(x.check_in)}, went out at ${t(x.break_out)} and punched nothing after: no break-in recorded, or left early?${e?.working ? ` Expected until ${minToHHMM(e.end_min)}.` : ''}`
      : `Arrived ${t(x.check_in)}; no check-out recorded${e?.working ? `. Expected until ${minToHHMM(e.end_min)}` : ''}.`;
    case 'missing_in': return `Left ${t(x.check_out)}; no check-in recorded${e?.working ? `. Expected from ${minToHHMM(e.start_min)}` : ''}.`;
    case 'missing_break_in': return `Went out at ${t(d.punches?.[0])}; no return punched.`;
    case 'missing_break_out': return `Came back at ${t(d.punches?.[0])}; going out was not punched.`;
    case 'missing_break': return `Worked across the ${e?.break_start != null ? `${minToHHMM(e.break_start)}–${minToHHMM(e.break_end)} ` : ''}break without punching it.`;
    case 'conflicting_punches': return `Reader punches at ${(d.punches || []).map(t).join(', ')} arrived after HR set this day by hand.`;
    case 'unscheduled': return `Punches on ${d.reason === 'holiday' ? 'a public holiday' : d.reason === 'leave' ? 'a day of approved leave' : 'a day off'}.`;
    case 'field': return 'Checked in by phone away from the office.';
    case 'long_day': return `${dur(d.span_min)} from arrival to departure (limit ${dur(d.limit_min)}).`;
    case 'short_day': return `${dur(d.worked_min)} worked; ${dur(d.expected_min)} expected.`;
    case 'night_punch': return `Punch at ${(d.punches || []).map(t).join(', ')}, outside working hours.`;
    default: return '';
  }
}
const expectedText = e => !e ? '—' : !e.working ? (e.reason === 'holiday' ? 'Public holiday' : e.reason === 'leave' ? 'On leave' : 'Day off')
  : `${minToHHMM(e.start_min)}–${minToHHMM(e.end_min)}`;

function StateBadge({ status }) {
  return <span className={'exc-state exc-' + status}>{STATE[status] || status}</span>;
}
function KindLabel({ kind }) {
  return <span className={'exc-kind cat-' + catOf(kind)}><i aria-hidden="true" />{KIND[kind] || kind}</span>;
}

// ---------- Reader incidents: one card per reader ----------
function Incidents({ list, onShowHeld }) {
  const { fmtStamp, fmtDate } = usePrefs();
  if (!list?.length) return null;
  return <div className="exc-incidents">{list.map(i => (
    <section key={i.device_id} className="exc-incident" aria-label={`Reader problem: ${i.name}`}>
      <div className="head">
        <strong>Fingerprint reader: {i.name}</strong>
        <span className="exc-state exc-held">{i.state === 'offline' ? i.state_text : i.holding ? 'Data not complete' : i.state_text}</span>
      </div>
      <p>{i.last_data_at ? <>No data has been received from this reader since <b>{fmtStamp(i.last_data_at)}</b>.</> : 'This reader has not sent anything yet.'}
        {i.last_error && <small className="muted"> Last error: {i.last_error}</small>}</p>
      {i.holding && <p>
        {i.waiting_days > 0 && <><b>{i.waiting_days}</b> employee-day{i.waiting_days === 1 ? '' : 's'} ({i.waiting_people} {i.waiting_people === 1 ? 'person' : 'people'}{i.first_date ? `, ${fmtDate(i.first_date)}${i.last_date !== i.first_date ? ` – ${fmtDate(i.last_date)}` : ''}` : ''}) are waiting for its data. </>}
        They are not marked absent or missing punches until the reader catches up; then they are worked out again from the punches it sends.
        {i.held_exceptions > 0 && <> <button className="link" onClick={onShowHeld}>{i.held_exceptions} exception{i.held_exceptions === 1 ? '' : 's'} on hold</button>.</>}
      </p>}
      <small className="muted">Check the reader's power and network cable, and that the office relay computer is on and connected.</small>
    </section>))}</div>;
}

// ---------- Repeated patterns: the same problem for the same person, again and again ----------
function Patterns({ list, onPick, active }) {
  const { fmtDate } = usePrefs();
  const [all, setAll] = useState(false);
  if (!list?.length) return null;
  const shown = all ? list : list.slice(0, 3);
  return (
    <section className="exc-patterns" aria-label="Repeated patterns">
      <h2>Repeated patterns</h2>
      <p className="hint">The same problem for the same person on several days: worth dealing with the cause once. Each day stays listed below.</p>
      <ul>{shown.map(p => {
        const on = active?.employee_id === p.employee_id && active.kind === p.kind;
        return <li key={p.employee_id + p.kind} className={on ? 'on' : ''}>
          <div className="grow"><strong>{p.full_name}</strong> <small>{p.employee_no}{p.department ? ` · ${p.department}` : ''}</small>
            <span>{KIND[p.kind] || p.kind} on <b>{p.days}</b> {p.kind.startsWith('missing') && p.days_at_work ? `of ${p.days_at_work} days at work` : `day${p.days === 1 ? '' : 's'}`}, {fmtDate(p.first_date)} – {fmtDate(p.last_date)}</span></div>
          <button className="quiet" onClick={() => onPick(on ? null : p)}>{on ? 'Show everyone' : 'Show these days'}</button>
        </li>; })}</ul>
      {list.length > 3 && <button className="link" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${list.length}`}</button>}
    </section>
  );
}

// ---------- One exception's day: everything HR needs to decide ----------
function ExceptionPanel({ id, user, onClose, onChanged, onCorrect }) {
  const { fmtDate, fmtTime, fmtStamp } = usePrefs();
  const [d, reload, error] = useLoad(`/attendance/exceptions/${id}/details`);
  const act = useAction();
  const [accepting, setAccepting] = useState(null);
  const [note, setNote] = useState('');
  if (!d) return <Drawer title="Exception" onClose={onClose}>{error ? <ErrorNote>{error}</ErrorNote> : <p className="muted">Loading…</p>}</Drawer>;
  const r = d.record, own = r.employee_id === user?.id, t = ts => ts ? fmtTime(ts) : '—';
  const after = () => { reload(); onChanged(); };
  const review = (x, on) => act.run(async () => { await api(`/attendance/exceptions/${x.id}/review`, { method: 'POST', body: { on } }); after(); });
  const accept = x => act.run(async () => { await api(`/attendance/exceptions/${x.id}/accept`, { method: 'POST', body: { note } }); setAccepting(null); setNote(''); after(); });
  const order = { pending: 0, under_review: 1, held: 2, resolved: 3 };
  const list = [...d.exceptions].sort((a, b) => order[a.exception_status] - order[b.exception_status]);
  const missing = new Set(list.filter(x => ['pending', 'under_review'].includes(x.exception_status)).flatMap(x => x.missing));
  const cell = k => r[k] ? t(r[k]) : missing.has(k) ? <span className="exc-missing">Missing</span> : '—';
  return (
    <Drawer title={r.full_name} subtitle={`${fmtDate(r.date)} · ID ${r.employee_no}${r.department ? ` · ${r.department}` : ''}`} avatar={r.full_name} onClose={onClose}>
      <h3 className="sub">Needs attention</h3>
      <ul className="exc-issues">{list.map(x => {
        const active = ['pending', 'under_review'].includes(x.exception_status);
        return <li key={x.id} className={x.id === d.exception_id ? 'this' : ''}>
          <div className="top"><KindLabel kind={x.kind} /><StateBadge status={x.exception_status} /></div>
          <p>{sentence(x, fmtTime)}</p>
          <small className="muted">
            {x.exception_status === 'under_review' && x.review_by_name && `Under review by ${x.review_by_name} since ${fmtStamp(x.review_at)}. `}
            {x.exception_status === 'resolved' && `${RESOLUTION[x.resolution] || 'Resolved'}${x.resolved_by_name ? ` by ${x.resolved_by_name}` : ''}, ${fmtStamp(x.resolved_at)}.${x.resolution_note && x.resolution !== 'cleared' ? ` “${x.resolution_note}”` : ''}`}
            {x.exception_status === 'held' && 'Waiting for the reader data for this day. It is worked out again when the data arrives.'}
            {x.origin === 'migrated' && ' Carried over from the earlier exceptions list.'}
          </small>
          {active && !own && canSettle(user) && <div className="actions">
            {isHr(user) && <button className="primary" onClick={() => onCorrect(r, x)}>{NEEDS_TIME.includes(x.kind) ? `Enter the verified ${x.kind === 'missing_in' ? 'check-in' : 'check-out'}` : 'Correct the record'}</button>}
            {canSettle(user) && !NEEDS_TIME.includes(x.kind) && accepting !== x.id && <button onClick={() => { setAccepting(x.id); setNote(''); }}>Accept as recorded</button>}
            {canSettle(user) && (x.exception_status === 'under_review'
              ? <button className="quiet" onClick={() => review(x, false)} disabled={act.busy}>Back to unresolved</button>
              : <button className="quiet" onClick={() => review(x, true)} disabled={act.busy}>Mark under review</button>)}
          </div>}
          {accepting === x.id && <form className="exc-accept" onSubmit={e => { e.preventDefault(); accept(x); }}>
            <label className="field"><span>Note for the record (optional)</span><input autoFocus value={note} maxLength={500} onChange={e => setNote(e.target.value)} placeholder="For example: agreed with the supervisor" /></label>
            <div className="row-end"><button type="button" onClick={() => setAccepting(null)}>Cancel</button><button className="primary" disabled={act.busy}>Accept as recorded</button></div>
          </form>}
          {active && own && <small className="muted">This is your own attendance: another HR officer decides on it.</small>}
        </li>; })}</ul>
      <ErrorNote>{act.error}</ErrorNote>

      <h3 className="sub">Expected and recorded</h3>
      <dl className="facts">
        <dt>Expected hours</dt><dd>{d.schedule ? `${minToHHMM(d.schedule.start_min)}–${minToHHMM(d.schedule.end_min)}${d.schedule.break_start != null ? `, break ${minToHHMM(d.schedule.break_start)}–${minToHHMM(d.schedule.break_end)}` : ''}` : 'Not a working day'}
          {d.holiday ? ' (public holiday)' : ''}{d.leave ? ` (${d.leave === 'full' ? 'on leave' : d.leave === 'am' ? 'morning off on leave' : 'afternoon off on leave'})` : ''}</dd>
        <dt>Check-in</dt><dd>{cell('check_in')}</dd><dt>Break-out</dt><dd>{cell('break_out')}</dd>
        <dt>Break-in</dt><dd>{cell('break_in')}</dd><dt>Check-out</dt><dd>{cell('check_out')}</dd>
        <dt>Hours worked</dt><dd>{r.worked_min ? `${hours(r.worked_min)} h` : '—'}</dd>
        <dt>Day</dt><dd>{r.status ? <Chip status={r.status} /> : '—'}{r.late_min > 0 && <small className="muted"> {r.late_min} min late</small>}{r.manual && <small className="muted"> · set by HR</small>}</dd>
      </dl>

      <h3 className="sub">Punches recorded</h3>
      {d.punches.length ? <ul className="punch-list">{d.punches.map((p, i) => <li key={i}><strong>{fmtTime(p.punched_at)}</strong> <span className="muted">{sourceText(p.device ? `${p.source}|${p.device}` : p.source)}{p.note ? ` · ${p.note}` : ''}</span></li>)}</ul>
        : <p className="muted">No punches on this day.</p>}

      {d.requests.length > 0 && <>
        <h3 className="sub">Correction requests</h3>
        <ul className="punch-list">{d.requests.map(c => <li key={c.id}><strong>{c.requested_in || '—'} to {c.requested_out || '—'}</strong> <Chip status={c.status} /><small className="muted"> “{c.reason}”{c.decided_by_name ? ` · decided by ${c.decided_by_name}` : ''}</small></li>)}</ul>
      </>}

      <h3 className="sub">History</h3>
      {d.history.length ? <ul className="history">{d.history.map(h => (
        <li key={h.id}><strong>{historyText(h)}</strong>
          <small className="muted">{h.by || 'System'} · {fmtStamp(h.at)}</small>
          {h.note && h.action === 'exception-accepted' && <small>“{h.note}”</small>}
          {h.before && h.after && TIMES.some(k => h.before[k] !== h.after[k]) &&
            <small>{TIMES.filter(k => h.before[k] !== h.after[k]).map(k => `${MISSING[k]} ${t(h.before[k])} → ${t(h.after[k])}`).join(' · ')}</small>}
        </li>))}</ul> : <p className="muted">No changes yet.</p>}
    </Drawer>
  );
}
const TIMES = ['check_in', 'break_out', 'break_in', 'check_out'];
const HISTORY = {
  'exception-raised': h => `${KIND[h.kind] || 'Exception'} raised`, 'exception-held': () => 'On hold: waiting for the reader data',
  'exception-released': () => 'Reader data arrived: still needs attention', 'exception-reopened': () => 'Opened again',
  'exception-cleared': () => 'Cleared: the punches on record complete the day', 'exception-review': () => 'Marked under review',
  'exception-review-cleared': () => 'Back to unresolved', 'exception-accepted': h => `${KIND[h.kind] || 'Exception'} accepted as recorded`,
  'exception-corrected': h => `${KIND[h.kind] || 'Exception'} settled by the correction`,
  'manual-edit': () => 'Record corrected by HR', 'correction-approved': () => 'Correction request approved', accept: () => 'Accepted as recorded',
  'bulk-fix': () => 'End of working day used (old bulk action)', review: () => 'Marked under review', 'review-cleared': () => 'Back to unresolved',
};
const historyText = h => h.correction || HISTORY[h.action]?.(h) || h.action;

// ---------- The page ----------
export function Exceptions({ user }) {
  const { t, fmtDate, fmtTime, fmtStamp } = usePrefs();
  const [params, setParams] = useSearchParams();
  const [tab, setTab] = useState('open');
  const [to, setTo] = useState(todayISO());
  const [from, setFrom] = useState(addDays(todayISO(), -60));
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState(params.get('flag') && params.get('flag') !== 'other' ? params.get('flag') : '');
  const [category, setCategory] = useState(params.get('flag') === 'other' ? 'other' : '');
  const [dept, setDept] = useState('');
  const [pattern, setPattern] = useState(null);
  const [grouped, setGrouped] = useState(false);
  const [page, setPage] = useState(0);
  const [chosen, setChosen] = useState([]);
  const [outcome, setOutcome] = useState(null);
  const [details, setDetails] = useState(null);
  const [fix, setFix] = useState(null);
  const range = `from=${from}&to=${to}`;
  const [summary, reloadSummary] = useLoad(`/attendance/exceptions/summary?${range}`);
  const [rows, reloadRows, error] = useLoad(`/attendance/exceptions?state=${tab}&${range}`);
  const [employees] = useLoad(isHr(user) ? '/employees' : null);
  const reload = () => { reloadSummary(); reloadRows(); };
  const act = useAction();
  const reset = () => { setPage(0); setChosen([]); setOutcome(null); };

  const depts = useMemo(() => [...new Map((rows || []).filter(r => r.department_id).map(r => [r.department_id, r.department])).entries()].sort((a, b) => a[1].localeCompare(b[1])), [rows]);
  const filtered = useMemo(() => {
    const s = fold(search);
    let list = (rows || []).filter(r =>
      (!s || fold(r.full_name).includes(s) || String(r.employee_no).toLowerCase().includes(s)) &&
      (!kind || r.kind === kind) &&
      (!category || (category === 'other' ? !NEEDS_TIME.includes(r.kind) : r.category === category)) &&
      (!dept || String(r.department_id) === dept) &&
      (!pattern || (r.employee_id === pattern.employee_id && r.kind === pattern.kind)));
    if (grouped) list = [...list].sort((a, b) => a.full_name.localeCompare(b.full_name) || (a.date < b.date ? 1 : -1));
    return list;
  }, [rows, search, kind, category, dept, pattern, grouped]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE)), at = Math.min(page, pages - 1);
  const shown = filtered.slice(at * PAGE, (at + 1) * PAGE);
  const selectable = (tab === 'open' || tab === 'review') && canSettle(user);
  const picked = filtered.filter(r => chosen.includes(r.id));
  const toggle = id => setChosen(chosen.includes(id) ? chosen.filter(x => x !== id) : [...chosen, id]);
  const bulk = action => act.run(async () => {
    const res = await api('/attendance/exceptions/bulk', { method: 'POST', body: { ids: picked.map(r => r.id), action } });
    const failed = res.results.filter(x => !x.ok);
    setOutcome({ action, done: res.done, failed: failed.map(x => ({ ...x, row: filtered.find(r => r.id === x.id) })) });
    setChosen(failed.map(x => x.id)); reload();
  });
  const counts = summary?.counts || {};
  const cats = summary?.by_category || {};
  const filtering = search || kind || category || dept || pattern;
  const clear = () => { setSearch(''); setKind(''); setCategory(''); setDept(''); setPattern(null); setParams({}); reset(); };
  const showTab = k => { setTab(k); reset(); };
  const total = (counts.open || 0) + (counts.review || 0);

  return (
    <Page wide title={t('Exceptions')}
      hint="Attendance days that need HR's attention. Records are never changed here by themselves: correct a day with verified times, accept it as recorded, or mark it under review."
      actions={isHr(user) && <button onClick={() => setFix({})}>Add a day by hand</button>}>
      <Incidents list={summary?.incidents} onShowHeld={() => showTab('held')} />

      <div className="exc-cats" role="group" aria-label="Unresolved and under review, by type">
        {Object.entries(CATEGORY).map(([k, label]) => (
          <button key={k} className={'exc-cat cat-' + k + (category === k ? ' on' : '')} aria-pressed={category === k}
            onClick={() => { setCategory(category === k ? '' : k); setKind(''); reset(); }}>
            <b>{cats[k] || 0}</b><span>{label}</span>
          </button>))}
      </div>

      <div className="tabs" role="tablist">
        {TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => showTab(k)}>{l} <span className="n">{counts[k] ?? ''}</span></button>)}
        {(counts.held > 0 || tab === 'held') && <button role="tab" aria-selected={tab === 'held'} className={tab === 'held' ? 'on' : ''} onClick={() => showTab('held')}>Waiting for reader data <span className="n">{counts.held ?? ''}</span></button>}
      </div>

      <div className="filters exc-filters">
        <input type="search" placeholder="Name or employee ID" value={search} onChange={e => { setSearch(e.target.value); reset(); }} aria-label="Search by name or employee ID" />
        <select value={kind} onChange={e => { setKind(e.target.value); setCategory(''); reset(); }} aria-label="Type of exception">
          <option value="">All types</option>
          {Object.entries(CATEGORY).map(([c, label]) => <optgroup key={c} label={label}>{Object.keys(KIND).filter(k => catOf(k) === c).map(k => <option key={k} value={k}>{KIND[k]}</option>)}</optgroup>)}
        </select>
        {depts.length > 1 && <select value={dept} onChange={e => { setDept(e.target.value); reset(); }} aria-label="Department">
          <option value="">All departments</option>{depts.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>}
        <label className="exc-range"><span>From</span><input type="date" value={from} max={to} onChange={e => { if (e.target.value) { setFrom(e.target.value); reset(); } }} /></label>
        <label className="exc-range"><span>to</span><input type="date" value={to} min={from} max={todayISO()} onChange={e => { if (e.target.value) { setTo(e.target.value); reset(); } }} /></label>
        <label className="check push"><input type="checkbox" checked={grouped} onChange={e => { setGrouped(e.target.checked); reset(); }} /> Group by employee</label>
      </div>
      {filtering && <p className="exc-filtering" role="status">Showing {filtered.length} of {rows?.length ?? 0}{pattern ? `: ${pattern.full_name}, ${KIND[pattern.kind].toLowerCase()}` : ''}{category === 'other' ? ': other than missing check-in or check-out' : ''}. <button className="link" onClick={clear}>Clear filters</button></p>}

      {tab === 'open' && (!filtering || pattern) && <Patterns list={summary?.patterns} active={pattern} onPick={p => { setPattern(p); reset(); }} />}

      <ErrorNote>{error || act.error}</ErrorNote>
      {selectable && picked.length > 0 && <div className="bulk-bar" role="region" aria-label="Chosen exceptions">
        <strong>{picked.length} chosen</strong>
        {tab === 'open' && <button onClick={() => bulk('review')} disabled={act.busy}>Mark under review</button>}
        {tab === 'review' && <button onClick={() => bulk('unreview')} disabled={act.busy}>Back to unresolved</button>}
        <button onClick={() => bulk('accept')} disabled={act.busy} title="Only exceptions that can be accepted as recorded are settled. A missing check-in or check-out needs a verified time.">Accept as recorded</button>
        <button className="quiet" onClick={() => setChosen([])}>Clear</button>
      </div>}
      {outcome && <p className={outcome.failed.length ? 'notice' : 'ok'} role="status">{outcome.done} exception{outcome.done === 1 ? '' : 's'} {outcome.action === 'accept' ? 'accepted' : outcome.action === 'review' ? 'marked under review' : 'back to unresolved'}.
        {outcome.failed.length > 0 && ` ${outcome.failed.length} could not be changed and ${outcome.failed.length === 1 ? 'is' : 'are'} still chosen: ${[...new Set(outcome.failed.map(x => x.error))].slice(0, 2).join(' ')}`}</p>}

      {rows && !filtered.length ? <Empty>{filtering ? 'Nothing matches these filters.' : tab === 'open' ? (total === 0 && !counts.held ? 'Nothing needs attention in this period.' : 'Nothing unresolved. Everything left is under review.') : tab === 'review' ? 'Nothing is under review.' : tab === 'held' ? 'Nothing is waiting for reader data.' : 'Nothing resolved in this period.'}</Empty>
        : rows && <>
          <div className="table-wrap"><table className="exc-table">
            <thead><tr>
              {selectable && <th className="pick"><input type="checkbox" aria-label="Choose all on this page" checked={shown.length > 0 && shown.every(r => chosen.includes(r.id))} onChange={e => setChosen(e.target.checked ? [...new Set([...chosen, ...shown.map(r => r.id)])] : chosen.filter(id => !shown.some(r => r.id === id)))} /></th>}
              <th>Employee</th><th>Date</th><th>Exception</th><th>Expected</th><th>Recorded</th><th>Missing</th><th>Source</th>
              <th>{tab === 'resolved' ? 'Resolution' : tab === 'review' ? 'Under review by' : tab === 'held' ? 'Waiting since' : 'Raised'}</th>
            </tr></thead>
            <tbody>{shown.map((r, i) => {
              const head = grouped && (i === 0 || shown[i - 1].employee_id !== r.employee_id);
              const many = grouped && filtered.filter(x => x.employee_id === r.employee_id).length;
              return [head && <tr key={'g' + r.employee_id + i} className="exc-group"><td colSpan={selectable ? 9 : 8}><strong>{r.full_name}</strong> <small>{r.employee_no}{r.department ? ` · ${r.department}` : ''} · {many} exception{many === 1 ? '' : 's'}</small></td></tr>,
                <tr key={r.id} className={'exc-row' + (chosen.includes(r.id) ? ' chosen' : '')} onClick={() => setDetails(r.id)} tabIndex={0} onKeyDown={e => e.key === 'Enter' && setDetails(r.id)}>
                  {selectable && <td className="pick" onClick={e => e.stopPropagation()}><input type="checkbox" checked={chosen.includes(r.id)} onChange={() => toggle(r.id)} aria-label={`Choose ${r.full_name}, ${r.date}`} /></td>}
                  <td><strong className="who">{r.full_name}</strong><small>ID {r.employee_no}{r.department ? ` · ${r.department}` : ''}</small></td>
                  <td className="nowrap">{fmtDate(r.date)}</td>
                  <td><KindLabel kind={r.kind} />{!NEEDS_TIME.includes(r.kind) && <small className="why">{sentence(r, fmtTime)}</small>}</td>
                  <td className="nowrap">{expectedText(r.expected)}{r.expected?.adjusted && <small>adjusted</small>}</td>
                  <td>{r.punches.length ? <span className="exc-punches">{r.punches.slice(0, 6).map((p, j) => <span key={j}>{fmtTime(p.at)}</span>)}{r.punches.length > 6 && <span>+{r.punches.length - 6}</span>}</span> : <span className="muted">None</span>}</td>
                  <td className="nowrap">{r.missing.length ? <span className="exc-missing">{r.missing.map(m => MISSING[m]).join(', ')}</span> : <span className="muted">—</span>}</td>
                  <td className="nowrap"><small>{r.sources.map(sourceText).join(', ') || (r.manual ? 'Entered by HR' : '—')}</small></td>
                  <td>{tab === 'resolved' ? <small>{RESOLUTION[r.resolution] || 'Resolved'}<br />{r.resolved_by_name || 'System'} · {fmtStamp(r.resolved_at)}</small>
                    : tab === 'review' ? <small>{r.review_by_name || '—'}<br />{fmtStamp(r.review_at)}</small>
                    : tab === 'held' ? <small>{fmtStamp(r.detail?.held_at || r.updated_at)}</small>
                    : r.origin === 'migrated' ? <small className="nowrap" title="Carried over from the exceptions list of the earlier version">Earlier list</small>
                    : <small>{fmtStamp(r.detected_at)}</small>}</td>
                </tr>]; })}</tbody>
          </table></div>
          {pages > 1 && <div className="pager" role="navigation" aria-label="Exception pages">
            <span className="soft">{at * PAGE + 1}–{Math.min(filtered.length, (at + 1) * PAGE)} of {filtered.length}</span>
            <button onClick={() => setPage(at - 1)} disabled={at === 0}>← Previous</button>
            <button onClick={() => setPage(at + 1)} disabled={at >= pages - 1}>Next →</button>
          </div>}
        </>}

      {details && !fix && <ExceptionPanel id={details} user={user} onClose={() => setDetails(null)} onChanged={reload}
        onCorrect={(record, x) => setFix({ ...record, flag: x.kind })} />}
      {fix && <FixRecord record={fix} employees={fix.employee_id ? null : employees} onClose={() => setFix(null)} onDone={() => { setFix(null); reload(); }} />}
    </Page>
  );
}
