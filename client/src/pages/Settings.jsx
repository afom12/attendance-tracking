import { useEffect, useState } from 'react';
import { api, useLoad, usePrefs, Page, Drawer, Field, ErrorNote, Empty, useAction, todayISO, isHrRole, isTechRole } from '../lib.jsx';
import { DaysEditor, toDays, fromDays } from './Employees.jsx';
import { EthiopianHolidays } from './Hr.jsx';

const RULES = [
  ['grace_min', 'Grace period (minutes after start before a check-in is late)'],
  ['break_grace_min', 'Break grace (minutes a break may run over, or the return be late, before it shows as a long break)'],
  ['leave_window_min', 'A punch counts as leaving from this many minutes before the end of the day (earlier: a break)'],
  ['half_day_min', 'Late by this many minutes or more counts as a half day'],
  ['early_tolerance_min', 'Leaving this many minutes early is still on time'],
  ['overtime_min', 'Minimum minutes after end of day that count as overtime'],
  ['dedupe_min', 'Ignore repeat punches within this many minutes'],
  ['correction_window_days', 'Working days an employee has to request a correction'],
  ['probation_months', 'Months a new employee is on probation'],
  ['probation_alert_days', 'Remind HR this many days before a probation ends'],
  ['absence_alert_days', 'Alert HR and the supervisor after this many working days absent in a row (0 = never)'],
  ['approval_reminder_days', 'Chase a request that has waited this many days for a decision (0 = never)'],
  ['carry_over_max_days', 'Unused annual leave days that move into the next year (0 = none)'],
  ['permission_max_hours', 'The longest permission for a few hours off, in hours (0 = no limit)'],
];
// Reader rules are technical: IT changes them on the Fingerprint readers page.
const READER_RULES = [
  ['device_alert_min', 'Tell IT when a fingerprint reader has been silent for this many minutes (0 = never)'],
  ['device_clock_tolerance_min', 'Refuse a punch dated more than this many minutes in the future (the reader clock is wrong)'],
  ['device_max_age_days', 'Refuse a punch from a reader that is older than this many days (0 = no limit; the file import has no limit)'],
];
const RULE_CHECKS = [
  ['overtime_needs_approval', 'Overtime counts only after it is approved'],
  ['annual_extra_day_every_2_years', 'Add 1 annual leave day for every 2 further years of service'],
  ['annual_leave_during_probation', 'People on probation may ask for annual leave'],
  ['annual_prorate_first_year', 'In the year someone starts, give annual leave only for the months worked'],
];

// Only the settings shown are sent, so HR and IT each save their own part.
function Rules({ rules = RULES, checks = RULE_CHECKS }) {
  const [s, reload] = useLoad('/settings');
  const [f, setF] = useState(null);
  const [saved, setSaved] = useState(false);
  const act = useAction();
  if (s && !f) setF(s);
  if (!f) return null;
  const save = e => { e.preventDefault(); act.run(async () => { await api('/settings', { method: 'PUT', body: Object.fromEntries([...rules, ...checks].map(([k]) => [k, f[k]])) }); reload(); setSaved(true); }); };
  return (
    <form onSubmit={save} className="form narrow">
      {rules.map(([k, label]) => <Field key={k} label={label}><input type="number" min="0" value={f[k]} onChange={e => { setSaved(false); setF({ ...f, [k]: e.target.value }); }} required /></Field>)}
      {checks.map(([k, label]) => <label key={k} className="check"><input type="checkbox" checked={f[k] === 'true'} onChange={e => { setSaved(false); setF({ ...f, [k]: String(e.target.checked) }); }} /> {label}</label>)}
      <ErrorNote>{act.error}</ErrorNote>
      <div className="row-end">{saved && <span className="ok">Saved</span>}<button className="primary" disabled={act.busy}>Save</button></div>
    </form>
  );
}

function Schedule({ setup }) {
  const shift = setup.shifts[0];
  const [days, setDays] = useState(toDays(setup.shift_days.filter(d => d.shift_id === shift.id)));
  const [saved, setSaved] = useState(false);
  const [range, setRange] = useState({ from: todayISO().slice(0, 8) + '01', to: todayISO() });
  const act = useAction(), redo = useAction();
  const save = () => act.run(async () => { await api(`/shifts/${shift.id}/days`, { method: 'PUT', body: { days: fromDays(days) } }); setSaved(true); });
  const [redone, setRedone] = useState(false);
  return (
    <div className="form">
      <p className="hint">The company's standard working days. Part-time staff get their own days on the Employees screen.</p>
      <DaysEditor days={days} onChange={d => { setSaved(false); setDays(d); }} />
      <ErrorNote>{act.error}</ErrorNote>
      <div className="row-end">{saved && <span className="ok">Saved</span>}<button className="primary" onClick={save} disabled={act.busy}>Save</button></div>
      <h2>Recalculate attendance</h2>
      <p className="hint">Use after changing rules, schedules or holidays for days already past. Records fixed by HR are not touched.</p>
      <div className="inline">
        <input type="date" value={range.from} onChange={e => setRange({ ...range, from: e.target.value })} aria-label="From" />
        <input type="date" value={range.to} max={todayISO()} onChange={e => setRange({ ...range, to: e.target.value })} aria-label="To" />
        <button disabled={redo.busy} onClick={async () => setRedone(await redo.run(() => api('/attendance/reprocess', { method: 'POST', body: range })))}>{redo.busy ? 'Working…' : 'Recalculate'}</button>
        {redone && <span className="ok">Done</span>}
      </div>
      <ErrorNote>{redo.error}</ErrorNote>
    </div>
  );
}

// One office per row; choosing it opens the details. The location decides whether a phone check-in is "in the office".
function OfficeForm({ office, onDone }) {
  const [f, setF] = useState({ name: '', address: '', latitude: '', longitude: '', radius_m: 100, ...office });
  const act = useAction(), locate = useAction();
  const [accuracy, setAccuracy] = useState(null);
  const set = k => e => setF({ ...f, [k]: e.target.value });
  const here = () => locate.run(async () => {
    if (!navigator.geolocation) throw new Error('This browser cannot read the location. Type the numbers instead.');
    const p = await new Promise((ok, no) => navigator.geolocation.getCurrentPosition(ok, () => no(new Error('The location could not be read. Allow location access, or type the numbers instead.')), { enableHighAccuracy: true, timeout: 15000 }));
    setF(x => ({ ...x, latitude: p.coords.latitude.toFixed(6), longitude: p.coords.longitude.toFixed(6) }));
    setAccuracy(Math.round(p.coords.accuracy));
  });
  const save = e => { e.preventDefault(); act.run(async () => { await api('/branches', { method: 'POST', body: f }); onDone(); }); };
  const hasPlace = f.latitude !== '' && f.latitude != null && f.longitude !== '' && f.longitude != null;
  return (
    <form onSubmit={save} className="form">
      <Field label="Office name"><input value={f.name} onChange={set('name')} required autoFocus={!office} /></Field>
      <Field label="Address"><input value={f.address || ''} onChange={set('address')} placeholder="For example Bole, Addis Ababa" /></Field>
      <h2 className="sub">Where the office is</h2>
      <p className="hint">Phone check-ins inside this area are accepted at once. Outside it, the employee must say where they are and HR reviews it.</p>
      <div className="inline"><button type="button" onClick={here} disabled={locate.busy}>{locate.busy ? 'Reading location…' : 'Use my current location'}</button>
        {accuracy != null && <small>Accurate to about {accuracy} metres{accuracy > 100 ? '. Try again near a window or outside' : ''}.</small>}</div>
      <ErrorNote>{locate.error}</ErrorNote>
      <div className="two">
        <Field label="Latitude"><input inputMode="decimal" value={f.latitude ?? ''} onChange={set('latitude')} placeholder="9.010000" /></Field>
        <Field label="Longitude"><input inputMode="decimal" value={f.longitude ?? ''} onChange={set('longitude')} placeholder="38.760000" /></Field>
      </div>
      <Field label="Office area, in metres around that point"><input type="number" min="20" max="5000" value={f.radius_m} onChange={set('radius_m')} required /><small>100 metres suits most buildings.</small></Field>
      {hasPlace && <a href={`https://www.openstreetmap.org/?mlat=${f.latitude}&mlon=${f.longitude}#map=18/${f.latitude}/${f.longitude}`} target="_blank" rel="noreferrer">Check this point on a map</a>}
      <ErrorNote>{act.error}</ErrorNote>
      <button className="primary" disabled={act.busy}>{office ? 'Save changes' : 'Add office'}</button>
    </form>
  );
}

function Offices({ setup, reload }) {
  const [open, setOpen] = useState(undefined);       // undefined = closed, null = new, object = existing
  const done = () => { setOpen(undefined); reload(); };
  return (<>
    <div className="actions" style={{ marginBottom: '1.5rem' }}><button className="primary" onClick={() => setOpen(null)}>Add an office</button></div>
    <ul className="list">{setup.branches.map(b => (
      <li key={b.id} className="click" onClick={() => setOpen(b)} onKeyDown={e => e.key === 'Enter' && setOpen(b)} tabIndex={0} role="button">
        <div className="grow"><strong>{b.name}</strong><small>{[b.address, `${b.departments} ${b.departments === 1 ? 'department' : 'departments'}`].filter(Boolean).join(', ')}</small></div>
        <div className="side">{b.latitude == null ? <span className="warn">Location not set</span> : <span className="time">{b.radius_m} m area</span>}<span className="chev" aria-hidden="true">›</span></div>
      </li>))}</ul>
    {open !== undefined && <Drawer title={open ? open.name : 'Add an office'} onClose={() => setOpen(undefined)}><OfficeForm office={open} onDone={done} /></Drawer>}
  </>);
}

function Departments({ setup, reload }) {
  const [employees] = useLoad('/employees');
  const [name, setName] = useState('');
  const [office, setOffice] = useState('');
  const act = useAction();
  const many = setup.branches.length > 1;          // the office choice only appears once there is more than one
  const save = body => act.run(async () => { await api('/departments', { method: 'POST', body }); setName(''); reload(); });
  return (
    <div className="form">
      <p className="hint">The supervisor of a department sees its attendance and approves its leave. Without a supervisor, requests go to HR.</p>
      <table><thead><tr><th>Department</th>{many && <th>Office</th>}<th>Supervisor</th></tr></thead>
        <tbody>{setup.departments.map(d => <tr key={d.id}><td>{d.name}</td>
          {many && <td><select value={d.branch_id || ''} onChange={e => save({ ...d, branch_id: e.target.value || null })} aria-label={`Office of ${d.name}`}>
            <option value="">None</option>{setup.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></td>}
          <td><select value={d.supervisor_id || ''} onChange={e => save({ ...d, supervisor_id: e.target.value || null })} aria-label={`Supervisor of ${d.name}`}>
            <option value="">None (HR approves)</option>{employees?.filter(e => e.active && !['employee', 'it_admin'].includes(e.role)).map(e => <option key={e.id} value={e.id}>{e.full_name}</option>)}</select></td></tr>)}</tbody></table>
      <form className="inline" onSubmit={e => { e.preventDefault(); save({ name, branch_id: (many ? office : '') || setup.branches[0]?.id }); }}>
        <input placeholder="New department name" value={name} onChange={e => setName(e.target.value)} required />
        {many && <select value={office} onChange={e => setOffice(e.target.value)} aria-label="Office of the new department" required>
          <option value="">Office…</option>{setup.branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select>}
        <button className="primary" disabled={act.busy}>Add department</button>
      </form>
      <ErrorNote>{act.error}</ErrorNote>
    </div>
  );
}

function Holidays({ setup, reload }) {
  const { fmtDate } = usePrefs();
  const [f, setF] = useState({ date: '', name: '' });
  const act = useAction();
  const add = e => { e.preventDefault(); act.run(async () => { await api('/holidays', { method: 'POST', body: f }); setF({ date: '', name: '' }); reload(); }); };
  const year = todayISO().slice(0, 4);
  const list = setup.holidays.filter(h => h.date >= year);
  return (
    <div className="form narrow">
      <p className="hint">Public holidays and company days off. Nobody is marked absent on these days.</p>
      <EthiopianHolidays onDone={reload} />
      {list.length ? <table><tbody>{list.map(h => <tr key={h.id}><td>{fmtDate(h.date)}</td><td>{h.name}</td>
        <td className="num"><button className="link" onClick={async () => { await api(`/holidays/${h.id}`, { method: 'DELETE' }); reload(); }}>Remove</button></td></tr>)}</tbody></table> : <Empty>No holidays entered yet.</Empty>}
      <form className="inline" onSubmit={add}>
        <input type="date" value={f.date} onChange={e => setF({ ...f, date: e.target.value })} required aria-label="Date" />
        <input placeholder="Holiday name" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} required /><button className="primary" disabled={act.busy}>Add</button>
      </form>
      <ErrorNote>{act.error}</ErrorNote>
    </div>
  );
}

function LeaveTypes({ setup, reload }) {
  const blank = { name: '', days_per_year: '', paid: true, calendar_days: false, active: true };
  const [f, setF] = useState(blank);
  const act = useAction();
  const save = e => { e.preventDefault(); act.run(async () => { await api('/leave-types', { method: 'POST', body: f }); setF(blank); reload(); }); };
  return (
    <div className="form">
      <p className="hint">Annual leave is 16 working days as confirmed. The other values are starting points: check each against company policy. A change applies to balances created afterwards.</p>
      <table><thead><tr><th>Type</th><th className="num">Days per year</th><th>Paid</th><th>Counts</th><th>In use</th><th></th></tr></thead>
        <tbody>{setup.leave_types.map(x => <tr key={x.id} className={x.active ? '' : 'inactive'}><td>{x.name}</td><td className="num">{x.days_per_year}</td><td>{x.paid ? 'Paid' : 'Unpaid'}</td><td>{x.calendar_days ? 'Calendar days' : 'Working days'}</td><td>{x.active ? 'Yes' : 'No'}</td>
          <td className="num"><button className="link" onClick={() => setF(x)}>Edit</button></td></tr>)}</tbody></table>
      <form onSubmit={save} className="inline">
        <input placeholder="Leave type name" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} required />
        <input type="number" min="0" step="0.5" placeholder="Days per year" value={f.days_per_year} onChange={e => setF({ ...f, days_per_year: e.target.value })} required />
        <label className="check"><input type="checkbox" checked={f.paid} onChange={e => setF({ ...f, paid: e.target.checked })} /> Paid</label>
        <label className="check"><input type="checkbox" checked={f.calendar_days} onChange={e => setF({ ...f, calendar_days: e.target.checked })} /> Count calendar days</label>
        <label className="check"><input type="checkbox" checked={f.active} onChange={e => setF({ ...f, active: e.target.checked })} /> In use</label>
        <button className="primary" disabled={act.busy}>{f.id ? 'Save changes' : 'Add leave type'}</button>
        {f.id && <button type="button" onClick={() => setF(blank)}>Cancel</button>}
      </form>
      <ErrorNote>{act.error}</ErrorNote>
    </div>
  );
}

// Reader health: is each reader connected, when did it last speak, and what went wrong if anything.
const STATE_TAG = { online: 'good', idle: '', offline: 'bad', never: 'warn' };
const KIND = { hikvision: 'Hikvision', zkteco: 'ZKTeco', api: 'Other system' };
function ago(ts) {
  if (!ts) return 'never';
  const m = Math.max(0, Math.round((Date.now() - new Date(ts)) / 60000));
  return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 2880 ? Math.round(m / 60) + ' h ago' : Math.round(m / 1440) + ' days ago';
}
function ReaderLog({ id }) {
  const { fmtStamp } = usePrefs();
  const [rows] = useLoad('/devices/' + id + '/log');
  if (!rows) return null;
  if (!rows.length) return <p className="hint">Nothing recorded yet.</p>;
  return <ul className="reader-log">{rows.map(l => <li key={l.id} className={'lv-' + l.level}>
    <span className="time">{fmtStamp(l.at)}</span><span>{l.message}{l.detail?.fingerprint_id && <small> Fingerprint ID {l.detail.fingerprint_id}, dated {fmtStamp(l.detail.time)}.</small>}</span></li>)}</ul>;
}
// The every-minute check that the reader answers on the office network, separate from whether it sends punches.
function LocalCheck({ d, onChange }) {
  const { fmtStamp } = usePrefs();
  const [editing, setEditing] = useState(false);
  const [ip, setIp] = useState(d.local_ip || '');
  const act = useAction();
  const save = e => { e.preventDefault(); act.run(async () => { await api('/devices/' + d.id + '/local-ip', { method: 'PUT', body: { local_ip: ip } }); setEditing(false); onChange(); }); };
  const check = () => act.run(async () => { await api('/devices/' + d.id + '/check', { method: 'POST' }); onChange(); });
  if (!d.local_ip || editing) return (
    <form className="local-check" onSubmit={save}>
      <small>Address on the office network</small>
      <p className="hint">The system checks every minute that the reader answers. Find the address on the reader under Menu &gt; Communication &gt; Wired Network.</p>
      <div className="inline">
        <input placeholder="For example 192.168.100.44" value={ip} onChange={e => setIp(e.target.value)} inputMode="decimal" aria-label="Reader address on the office network" />
        <button className="primary" disabled={act.busy}>{act.busy ? 'Checking…' : 'Save and check'}</button>
        {editing && <button type="button" className="link" onClick={() => { setEditing(false); setIp(d.local_ip || ''); act.setError(''); }}>Cancel</button>}
      </div>
      {act.error && <p className="error" role="alert">{act.error}</p>}
    </form>
  );
  const since = d.unreachable_since && fmtStamp(d.unreachable_since);
  return (
    <div className="local-check">
      <small>Office network</small>
      <p>
        {d.reachable === true && <span className="tag good">Reachable</span>}
        {d.reachable === false && <span className="tag bad">Not reachable</span>}
        {d.reachable === null && <span className="tag">Not checked yet</span>}
        {' '}<span>{d.local_ip}</span>{d.reach_checked_at && <small> · checked {ago(d.reach_checked_at)}</small>}
      </p>
      {d.reachable === false && <p className="error" role="alert">No answer from the reader since {since}. Check its power and network cable, and that this computer is still connected to the reader&apos;s network.{!d.unreachable && ' (HR is told if it lasts a few minutes.)'}</p>}
      {d.reachable === true && d.state === 'never' && !d.pull_password_saved && <p className="hint">The reader is switched on and on the network, but has not sent anything yet. Check its HTTP Listening setting, or fetch the punches with the reader's login below.</p>}
      {act.error && <p className="error" role="alert">{act.error}</p>}
      <div className="reader-actions">
        <button className="link" disabled={act.busy} onClick={check}>{act.busy ? 'Checking…' : 'Check now'}</button>
        <button className="link" onClick={() => setEditing(true)}>Change address</button>
      </div>
    </div>
  );
}
// The people registered on the reader, added to this system in one step.
const PEOPLE_STATUS = { linked: ['good', 'Already linked'], match: ['warn', 'Same name found'], new: ['', 'Not in the system'] };
function ReaderPeople({ d, setup }) {
  const [rows, setRows] = useState(null);
  const [pick, setPick] = useState(new Set());
  const [dept, setDept] = useState('');
  const [probation, setProbation] = useState(false);
  const [done, setDone] = useState(null);
  const load = useAction(), save = useAction();
  const read = () => load.run(async () => {
    const list = await api('/devices/' + d.id + '/people');
    setRows(list); setPick(new Set(list.filter(p => p.status !== 'linked').map(p => p.fingerprint_id)));
  });
  useEffect(() => { read(); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = fp => { const s = new Set(pick); s.has(fp) ? s.delete(fp) : s.add(fp); setPick(s); };
  const chosen = st => (rows || []).filter(p => p.status === st && pick.has(p.fingerprint_id)).map(p => p.fingerprint_id);
  const add = () => save.run(async () => {
    setDone(await api('/devices/' + d.id + '/people', { method: 'POST', body: { link: chosen('match'), create: chosen('new'), department_id: dept || null, on_probation: probation } }));
    read();
  });
  if (!rows) return <p className="hint">{load.busy ? 'Reading the people on the reader…' : ''}{load.error && <span className="error"> {load.error}</span>}</p>;
  const nLink = chosen('match').length, nNew = chosen('new').length;
  return (
    <div className="local-check">
      <p className="hint">{rows.length} people on the reader. Each person&apos;s reader number becomes their Fingerprint ID and their login ID. Untick anyone who should not be added.</p>
      <ul className="list reader-people">{rows.map(p => (
        <li key={p.fingerprint_id}>
          <label className="inline">
            <input type="checkbox" disabled={p.status === 'linked'} checked={p.status === 'linked' || pick.has(p.fingerprint_id)} onChange={() => toggle(p.fingerprint_id)} />
            <span className="grow"><strong>{p.name || '(no name on the reader)'}</strong> <small>number {p.fingerprint_id}{p.employee_name && p.employee_name !== p.name ? ' · ' + p.employee_name : ''}</small></span>
            <span className={'tag ' + PEOPLE_STATUS[p.status][0]}>{PEOPLE_STATUS[p.status][1]}</span>
          </label>
        </li>))}
      </ul>
      {nNew > 0 && <div className="inline">
        <select value={dept} onChange={e => setDept(e.target.value)} aria-label="Department for the new people">
          <option value="">Department: none yet</option>
          {setup.departments?.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
        <label className="inline"><input type="checkbox" checked={probation} onChange={e => setProbation(e.target.checked)} /> New people are on probation</label>
      </div>}
      {save.error && <p className="error" role="alert">{save.error}</p>}
      {done && <div className="ok" role="status">
        <p>{done.created.length} added, {done.linked.length} linked. Their punches now count.</p>
        {done.created.length > 0 && <><p className="hint">First-time passwords (each person must change it at first login). Note them now; they are not shown again.</p>
          <ul className="list">{done.created.map(c => <li key={c.employee_no}><span className="grow">{c.full_name}</span> <code>{c.employee_no}</code> <code>{c.temp_password}</code></li>)}</ul></>}
      </div>}
      <div className="reader-actions">
        <button className="primary" disabled={save.busy || !(nLink + nNew)} onClick={add}>{save.busy ? 'Adding…' : `Add ${nNew} new, link ${nLink}`}</button>
        <button className="link" disabled={load.busy} onClick={read}>Read again</button>
      </div>
    </div>
  );
}
// Fetching punches from the reader with its web login, instead of (or as well as) the reader sending them.
function ReaderFetch({ d, onChange, setup }) {
  const [people, setPeople] = useState(false);
  const [editing, setEditing] = useState(false);
  const [f, setF] = useState({ user: d.pull_user || 'admin', password: '' });
  const [from, setFrom] = useState('');
  const [result, setResult] = useState(null);
  const act = useAction();
  const said = r => { setResult(r); onChange(); };
  const save = e => { e.preventDefault(); act.run(async () => { said(await api('/devices/' + d.id + '/pull', { method: 'PUT', body: { ...f, enabled: true } })); setEditing(false); setF({ ...f, password: '' }); }); };
  const now = body => act.run(async () => said(await api('/devices/' + d.id + '/pull', { method: 'POST', body })));
  const stop = () => act.run(async () => said(await api('/devices/' + d.id + '/pull', { method: 'PUT', body: { user: d.pull_user || 'admin', enabled: false } })));
  if (!d.local_ip) return null;
  const outcome = result && (result.ok
    ? <p className="ok" role="status">Fetched: {result.saved} new punch{result.saved === 1 ? '' : 'es'}{result.duplicates ? `, ${result.duplicates} already here` : ''}{result.refused ? `, ${result.refused} refused (see what happened)` : ''}.</p>
    : result.error && <p className="error" role="alert">{result.error}</p>);
  if (!d.pull_password_saved || editing) return (
    <form className="local-check" onSubmit={save}>
      <small>Fetch punches from the reader</small>
      <p className="hint">The system logs in to the reader every two minutes and collects new punches, including any made while this computer was off. Use the login of the reader&apos;s web page.</p>
      <div className="inline">
        <input placeholder="Username" value={f.user} onChange={e => setF({ ...f, user: e.target.value })} autoComplete="off" aria-label="Reader username" required />
        <input type="password" placeholder="Password" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} autoComplete="new-password" aria-label="Reader password" required />
        <button className="primary" disabled={act.busy}>{act.busy ? 'Trying…' : 'Save and fetch'}</button>
        {editing && <button type="button" className="link" onClick={() => setEditing(false)}>Cancel</button>}
      </div>
      {act.error && <p className="error" role="alert">{act.error}</p>}
      {outcome}
    </form>
  );
  return (
    <div className="local-check">
      <small>Fetch punches from the reader</small>
      <p>
        {d.pull_enabled ? (d.last_pull_error ? <span className="tag bad">Not working</span> : <span className="tag good">On, every 2 minutes</span>) : <span className="tag warn">Paused</span>}
        {d.last_pull_ok_at && <small> · last fetched {ago(d.last_pull_ok_at)}{d.last_pull_saved != null && `, ${d.last_pull_saved} new`}</small>}
      </p>
      {d.last_pull_error && !result && <p className="error" role="alert">{d.last_pull_error}</p>}
      {act.error && <p className="error" role="alert">{act.error}</p>}
      {outcome}
      <div className="inline">
        <label className="hint" htmlFor={'from-' + d.id}>Collect older punches from</label>
        <input id={'from-' + d.id} type="date" value={from} max={todayISO()} onChange={e => setFrom(e.target.value)} />
        <button className="link" disabled={act.busy || !from} onClick={() => now({ from })}>Fetch from this date</button>
      </div>
      <div className="reader-actions">
        <button className="link" disabled={act.busy} onClick={() => now({})}>{act.busy ? 'Fetching…' : 'Fetch now'}</button>
        <button className="link" onClick={() => { setEditing(true); setResult(null); }}>Change login</button>
        <button className="link" aria-expanded={people} onClick={() => setPeople(!people)}>{people ? 'Hide' : 'Show'} people on this reader</button>
        {d.pull_enabled ? <button className="link" disabled={act.busy} onClick={stop}>Pause</button>
          : <button className="link" disabled={act.busy} onClick={() => act.run(async () => said(await api('/devices/' + d.id + '/pull', { method: 'PUT', body: { user: d.pull_user || 'admin', enabled: true } })))}>Resume</button>}
      </div>
      {people && <ReaderPeople d={d} setup={setup} />}
    </div>
  );
}
function Reader({ d, onRemove, onChange, setup }) {
  const { fmtStamp } = usePrefs();
  const [open, setOpen] = useState('');
  const fresh = d.last_error_at && Date.now() - new Date(d.last_error_at) < 864e5;
  const url = d.kind === 'zkteco' ? null : '/hik/' + d.api_key;
  return (
    <li className="reader">
      <header>
        <span className={'pulse ' + (d.state === 'online' ? 'on' : d.state === 'offline' ? 'off' : 'wait')} />
        <div className="grow"><strong>{d.name}</strong><small>{[KIND[d.kind] || 'Not connected yet', 'serial ' + d.serial_no, d.branch].filter(Boolean).join(' · ')}</small></div>
        <span className={'tag ' + STATE_TAG[d.state]}>{d.state_text}</span>
      </header>
      <dl className="facts">
        <div><dt>Last heard from</dt><dd title={d.last_sync_at ? fmtStamp(d.last_sync_at) : ''}>{ago(d.last_sync_at)}</dd></div>
        <div><dt>Last punch received</dt><dd title={d.last_punch_at ? fmtStamp(d.last_punch_at) : ''}>{ago(d.last_punch_at)}</dd></div>
        <div><dt>Punches today</dt><dd>{d.punches_today}</dd></div>
        <div><dt>Last 7 days</dt><dd>{d.punches_week}</dd></div>
      </dl>
      <LocalCheck d={d} onChange={onChange} />
      {d.kind !== 'zkteco' && <ReaderFetch d={d} onChange={onChange} setup={setup} />}
      {d.state === 'offline' && !d.unreachable && <p className="error" role="alert">This reader is not sending anything. Check its power and its network. Staff can check in by phone until it is back; afterwards, import the reader&apos;s own record file for the missing time.</p>}
      {d.state === 'never' && <p className="hint">Waiting for the first message. On a Hikvision reader, enter the address below under Configuration &gt; Network &gt; Advanced &gt; HTTP Listening, then touch the reader once.</p>}
      {d.state !== 'offline' && fresh && <p className="error" role="alert">{d.last_error} <small>({ago(d.last_error_at)}{d.errors_day > 1 ? ', ' + d.errors_day + ' problems in the last day' : ''})</small></p>}
      {d.unknown_ids > 0 && <p className="hint"><span className="warn">{d.unknown_ids} fingerprint ID{d.unknown_ids === 1 ? '' : 's'} on this reader belong to nobody.</span> Open Employees and give each ID to the right person; their punches then count.</p>}
      {url && <p className="addr"><small>HTTP Listening URL</small><code>{url}</code></p>}
      <div className="reader-actions">
        <button className="link" aria-expanded={open === 'log'} onClick={() => setOpen(open === 'log' ? '' : 'log')}>{open === 'log' ? 'Hide' : 'Show'} what happened</button>
        {d.last_payload && <button className="link" aria-expanded={open === 'msg'} onClick={() => setOpen(open === 'msg' ? '' : 'msg')}>{open === 'msg' ? 'Hide' : 'Show'} last message</button>}
        <button className="link danger" onClick={onRemove}>Remove</button>
      </div>
      {open === 'log' && <ReaderLog id={d.id} />}
      {open === 'msg' && <><p className="hint">Exactly what the reader last sent (pictures left out). Useful when a reader is connected but its punches do not appear.</p><pre className="payload">{d.last_payload}</pre></>}
    </li>
  );
}
function Devices({ setup }) {
  const [rows, reload] = useLoad('/devices');
  const [f, setF] = useState({ name: '', serial_no: '' });
  const [csv, setCsv] = useState('');
  const [result, setResult] = useState(null);
  const act = useAction(), imp = useAction();
  // Reader health changes by itself, so the screen keeps itself current.
  useEffect(() => { const id = setInterval(reload, 30000); return () => clearInterval(id); }, [reload]);
  const add = e => { e.preventDefault(); act.run(async () => { await api('/devices', { method: 'POST', body: { ...f, branch_id: setup.branches[0]?.id } }); setF({ name: '', serial_no: '' }); reload(); }); };
  const remove = d => async () => { if (window.confirm('Remove ' + d.name + '? Its past punches are kept.')) { await api('/devices/' + d.id, { method: 'DELETE' }); reload(); } };
  const down = rows?.filter(d => d.state === 'offline').length || 0;
  return (
    <div className="form">
      <p className="hint">Each reader sends its punches here as they happen. <strong>Hikvision:</strong> open the reader&apos;s web page, go to Configuration &gt; Network &gt; Advanced &gt; HTTP Listening, and enter this system&apos;s address with the URL shown on the reader&apos;s card. <strong>ZKTeco:</strong> set the cloud (ADMS) server address to this system. If a reader cannot send, use the file import further down.</p>
      {rows?.length > 0 && (down > 0 || rows.some(d => d.state !== 'never')) && <p className={down ? 'error' : 'ok'} role="status">{down ? down + ' of ' + rows.length + ' reader' + (rows.length === 1 ? '' : 's') + (down === 1 ? ' is' : ' are') + ' not connected.' : 'Every connected reader is working.'}</p>}
      {rows?.length ? <ul className="readers">{rows.map(d => <Reader key={d.id} d={d} onRemove={remove(d)} onChange={reload} setup={setup} />)}</ul> : rows && <Empty>No readers registered yet.</Empty>}
      <form className="inline" onSubmit={add}>
        <input placeholder="Name, for example Front door" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} required />
        <input placeholder="Serial number" value={f.serial_no} onChange={e => setF({ ...f, serial_no: e.target.value })} required /><button className="primary" disabled={act.busy}>Add reader</button>
      </form>
      <ErrorNote>{act.error}</ErrorNote>
      <h2>Reader rules</h2>
      <Rules rules={READER_RULES} checks={[]} />
      <h2>Import punches from a file</h2>
      <p className="hint">If a reader cannot send punches itself, or it was not connected for a while, export its record and paste it here. One punch per line: fingerprint ID, then date and time, for example <code>101,2026-11-12 08:44:00</code>. Importing the same lines twice is safe.</p>
      <textarea rows="5" value={csv} onChange={e => setCsv(e.target.value)} placeholder="101,2026-11-12 08:44:00" aria-label="Punch lines" />
      <ErrorNote>{imp.error}</ErrorNote>
      <div className="row-end">{result && <span className="ok">{result.saved} new punches saved{result.unknown ? ', ' + result.unknown + ' from unknown fingerprint IDs' : ''}</span>}
        <button disabled={imp.busy || !csv.trim()} onClick={() => imp.run(async () => { setResult(await api('/punches/import', { method: 'POST', body: { csv } })); setCsv(''); reload(); })}>Import</button></div>
    </div>
  );
}

function Audit() {
  const { fmtStamp } = usePrefs();
  const [rows] = useLoad('/audit');
  return rows?.length ? (
    <div className="table-wrap"><table>
      <thead><tr><th>When</th><th>Who</th><th>Action</th><th>On</th><th>Before → after</th></tr></thead>
      <tbody>{rows.map(a => <tr key={a.id}><td>{fmtStamp(a.created_at)}</td><td>{a.user_name || 'System'}</td><td>{a.action}</td><td>{a.entity} {a.entity_id}</td>
        <td><details><summary>Show</summary><pre>{JSON.stringify({ before: a.old_value, after: a.new_value }, null, 1)}</pre></details></td></tr>)}</tbody>
    </table></div>
  ) : rows && <Empty>No changes recorded yet.</Empty>;
}

// Is the data safe? When the last backup was made, when one was last restored as a test, and what went wrong if anything.
function Backups({ user }) {
  const { fmtStamp } = usePrefs();
  const [b, reload] = useLoad('/system/backup');
  const make = useAction(), test = useAction();
  const [done, setDone] = useState('');
  if (!b) return null;
  const kb = n => n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
  const ageDays = b.last_ok_at ? (Date.now() - new Date(b.last_ok_at)) / 864e5 : Infinity;
  return (
    <div className="form">
      {!b.enabled
        ? <p className="error" role="alert">Backups are not switched on. Whoever runs the server must set <code>BACKUP_DIR</code> to a folder for the backup files. Until then, a broken disk would lose every record.</p>
        : <p className="hint">The server makes one backup every day and keeps them for {b.keep_days} days. Once a week the newest backup is restored into a spare database to prove it works. Copy the backup folder to another computer or a cloud drive as well: a backup on the same disk does not survive that disk.</p>}
      <ul className="list">
        <li><div className="grow"><strong>Last backup</strong><small>{b.last_ok_at ? fmtStamp(b.last_ok_at) : 'Never'}{b.latest ? ` · ${b.latest.name} · ${kb(b.latest.size)}` : ''}</small></div>
          {b.enabled && (ageDays > 2 ? <small className="warn">{b.last_ok_at ? 'more than 2 days old' : 'none yet'}</small> : <span className="ok">up to date</span>)}</li>
        <li><div className="grow"><strong>Last restore test</strong><small>{b.verified_at ? `${fmtStamp(b.verified_at)} · ${b.verified_file}` : 'Never'}</small></div>
          {b.verified_at && !b.verify_error && <span className="ok">passed</span>}</li>
        <li><div className="grow"><strong>Backups kept</strong><small>{b.count} file{b.count === 1 ? '' : 's'}</small></div></li>
      </ul>
      {b.last_error && <ErrorNote>The last backup failed: {b.last_error}</ErrorNote>}
      {b.verify_error && <ErrorNote>The last restore test failed: {b.verify_error}</ErrorNote>}
      <ErrorNote>{make.error || test.error}</ErrorNote>
      {isTechRole(user) && b.enabled && <div className="row-end">{done && <span className="ok">{done}</span>}
        <button disabled={make.busy || test.busy || !b.count} onClick={() => { setDone(''); test.run(async () => { const r = await api('/system/backup/verify', { method: 'POST' }); setDone(`Restore test passed: ${r.checked.rows} rows in ${r.checked.tables} tables match`); reload(); }).finally(reload); }}>{test.busy ? 'Testing…' : 'Test the newest backup'}</button>
        <button className="primary" disabled={make.busy || test.busy} onClick={() => { setDone(''); make.run(async () => { await api('/system/backup', { method: 'POST' }); setDone('Backup made'); reload(); }).finally(reload); }}>{make.busy ? 'Backing up…' : 'Back up now'}</button></div>}
    </div>
  );
}

// The last value says who opens each section: HR policy for HR, technical settings for IT. The administrator
// opens both. The server refuses the same way, so hiding a section here is a convenience, not the protection.
const SECTIONS = [
  ['Working hours', 'The normal working days and times, and recalculating past days', 'Schedule', isHrRole],
  ['Attendance rules', 'Grace period, half days, overtime and corrections', 'Rules', isHrRole],
  ['Departments', 'Departments and who supervises each one', 'Departments', isHrRole],
  ['Holidays', 'Public holidays and company days off', 'Holidays', isHrRole],
  ['Leave types', 'Kinds of leave and how many days each gives', 'Leave types', isHrRole],
  ['Offices', 'Office addresses and the area where phone check-ins count as in the office', 'Offices', isTechRole],
  ['Fingerprint readers', 'Reader addresses and logins, whether each one is connected, its log, reader rules, and bringing in records from a file', 'Devices', isTechRole],
  ['Backups', 'Whether the records are safely copied, and when that was last tested', 'Backups', isTechRole],
  ['Change history', 'Who changed what, and when', 'Audit log', isTechRole],
];

export default function Settings({ user }) {
  const { t } = usePrefs();
  // A notification can open one section directly: /settings?tab=Backups
  const [tab, setTab] = useState(() => new URLSearchParams(window.location.search).get('tab') || '');
  const [setup, reload] = useLoad('/setup');
  if (!setup) return null;
  const mine = SECTIONS.filter(x => x[3](user));
  const current = mine.find(x => x[2] === tab);
  if (!current) return (
    <Page title={t('Settings')}>
      <ul className="list">{mine.map(([title, about, key]) => (
        <li key={key} className="click" onClick={() => setTab(key)} onKeyDown={e => e.key === 'Enter' && setTab(key)} tabIndex={0} role="button">
          <div className="grow"><strong>{title}</strong><small>{about}</small></div><span className="chev" aria-hidden="true">›</span>
        </li>))}</ul>
    </Page>
  );
  return (
    <Page wide={tab === 'Audit log' || tab === 'Devices'} title={current[0]} hint={<button className="link" onClick={() => setTab('')}>‹ {t('Settings')}</button>}>
      {tab === 'Rules' && <Rules />}
      {tab === 'Schedule' && <Schedule setup={setup} />}
      {tab === 'Offices' && <Offices setup={setup} reload={reload} />}
      {tab === 'Departments' && <Departments setup={setup} reload={reload} />}
      {tab === 'Holidays' && <Holidays setup={setup} reload={reload} />}
      {tab === 'Leave types' && <LeaveTypes setup={setup} reload={reload} />}
      {tab === 'Devices' && <Devices setup={setup} />}
      {tab === 'Backups' && <Backups user={user} />}
      {tab === 'Audit log' && <Audit />}
    </Page>
  );
}
