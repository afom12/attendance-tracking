// Monitor (IT admin and administrator; the server refuses everyone else with 403): the fingerprint readers, the
// office computer that runs the relay, and who is logged in. Refreshed every 30 seconds. The details of a problem
// are on System health; each row links there.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useLoad, usePrefs, useAction, Page, Modal, ErrorNote, Icon, ROLE_LABEL } from '../lib.jsx';
import { SortTable, Chip } from '../ittable.jsx';

const TONE = { green: 'ok', amber: 'warn', red: 'bad', grey: 'off' };
const WORD = { green: 'Working', amber: 'Check', red: 'Not working', grey: 'Not known' };
const ago = ts => { if (!ts) return ''; const m = Math.round((Date.now() - new Date(ts)) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.floor(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`; };
const Details = () => <Link className="button quiet" to="/health">Details <Icon name="arrow" /></Link>;

function SignOut({ s, onClose, onDone }) {
  const act = useAction();
  const go = () => act.run(async () => { await api(`/sessions/${s.id}/end`, { method: 'POST', body: {} }); onDone(); onClose(); });
  return (
    <Modal title={`Sign out ${s.full_name}`} onClose={onClose}>
      <div className="form">
        <p>This session ({s.device}{s.ip ? `, ${s.ip}` : ''}) stops working at once: {s.full_name} has to log in again on that device. Their other sessions are not affected. Written to Change history.</p>
        <ErrorNote>{act.error}</ErrorNote>
        <div className="inline"><button className="danger" onClick={go} disabled={act.busy}>Sign out this session</button><button className="quiet" onClick={onClose}>Cancel</button></div>
      </div>
    </Modal>
  );
}

export function Monitor() {
  const { fmtStamp, t } = usePrefs();
  const [m, reload, error] = useLoad('/monitor');
  const [which, setWhich] = useState('now');
  const [ending, setEnding] = useState(null);
  useEffect(() => {
    const id = setInterval(() => { if (document.visibilityState === 'visible') reload(); }, 30000);
    return () => clearInterval(id);
  }, [reload]);
  const when = ts => (ts ? <>{fmtStamp(ts)}<small>{ago(ts)}</small></> : 'Never');

  const deviceCols = [
    { key: 'name', label: 'Reader', render: d => <strong>{d.name}</strong> },
    { key: 'ip', label: 'IP address', render: d => (d.ip ? <span className="it-mono">{d.ip}</span> : 'Not known') },
    { key: 'model', label: 'Model / serial', value: d => d.model || d.serial_no, render: d => <>{d.model || 'Model not known'}<small className="it-mono">{d.reader_serial || d.serial_no}</small></> },
    { key: 'state', label: 'Status', value: d => d.online, render: d => <Chip tone={d.online ? 'ok' : d.state === 'never' ? 'off' : 'bad'}>{d.online ? 'Online' : 'Offline'}</Chip> },
    { key: 'last_contact', label: 'Last contact', value: d => (d.last_contact ? new Date(d.last_contact) : null), render: d => when(d.last_contact) },
    { key: 'punches_today', label: 'Punches today' },
    { key: 'address', label: 'Address', value: d => !!d.address_note, render: d => (d.address_note ? <><Chip tone="warn">Can change</Chip><small>{d.address_note.trim()}</small></> : d.dhcp === false ? <Chip tone="ok">Fixed</Chip> : '—') },
    { key: 'go', label: '', sort: false, render: () => <Details /> },
  ];
  const relayCols = [
    { key: 'host', label: 'Computer', render: r => <strong>{r.host || 'Not known'}</strong> },
    { key: 'ip', label: 'Local IP', render: r => (r.ip ? <span className="it-mono">{r.ip}</span> : 'Not known (older relay)') },
    { key: 'version', label: 'Relay version', render: r => <>{r.version || 'Not known'}{r.version_old && <small><Chip tone="warn">Update: {m.relay_version}</Chip></small>}</> },
    { key: 'status', label: 'Status', render: r => <><Chip tone={TONE[r.status]}>{WORD[r.status]}</Chip><small>{r.status_text}</small></> },
    { key: 'last_report', label: 'Last report', value: r => new Date(r.last_report), render: r => when(r.last_report) },
    { key: 'reader_ok_at', label: 'Last reader fetch', value: r => (r.reader_ok_at ? new Date(r.reader_ok_at) : null), render: r => when(r.reader_ok_at) },
    { key: 'last_error', label: 'Last error', render: r => r.last_error || 'None' },
    { key: 'go', label: '', sort: false, render: () => <Details /> },
  ];
  const sessionCols = [
    { key: 'full_name', label: 'Who', render: s => <><strong>{s.full_name}</strong><small>{s.employee_no} · {t(ROLE_LABEL[s.role] || s.role)}</small></> },
    { key: 'state', label: 'Status', value: s => ({ active: 0, idle: 1, ended: 2 }[s.state]), render: s => (s.state === 'active' ? <Chip tone="ok">Active now</Chip>
      : s.state === 'idle' ? <Chip tone="off">Idle</Chip> : <><Chip tone="off">Ended</Chip><small>{s.ended}{s.ended_by ? ` (${s.ended_by})` : ''}</small></>) },
    { key: 'ip', label: 'IP address', render: s => <span className="it-mono">{s.ip || '—'}</span> },
    { key: 'device', label: 'Device / browser', render: s => <>{s.device}{s.desktop_app && <small>Desktop app</small>}</> },
    { key: 'started_at', label: 'Logged in', value: s => new Date(s.started_at), render: s => fmtStamp(s.started_at) },
    { key: 'last_seen', label: 'Last activity', value: s => new Date(s.last_seen), render: s => when(s.last_seen) },
    { key: 'go', label: '', sort: false, render: s => (s.can_end ? <button className="quiet" onClick={() => setEnding(s)}>Sign out</button> : null) },
  ];
  const sessions = (m?.sessions || []).filter(s => which === 'all' || s.state === 'active');
  return (
    <Page title="Monitor" wide hint="Readers, the office computer and who is logged in. Refreshed every 30 seconds."
      actions={<button className="quiet" onClick={reload}><Icon name="refresh" />Refresh</button>}>
      <ErrorNote>{error}</ErrorNote>
      {!m && !error && <div className="skeleton" />}
      {m && <>
        <section className="it-section" aria-labelledby="mon-dev">
          <header><div><h2 id="mon-dev">Fingerprint readers</h2><p>Checked {fmtStamp(m.generated_at)}.</p></div></header>
          <SortTable columns={deviceCols} rows={m.devices} caption="Fingerprint readers" empty="No reader is registered (Settings → Fingerprint readers)." />
        </section>
        <section className="it-section" aria-labelledby="mon-relay">
          <header><div><h2 id="mon-relay">Office computer (relay)</h2><p>The computer that reads the reader and sends the punches.</p></div></header>
          <SortTable columns={relayCols} rows={m.relay} rowKey={r => r.host || 'relay'} caption="Office computer"
            empty={<>No report from the office computer yet: it runs an older relay, or the relay is not installed. <Chip tone={TONE[m.relay_status]}>{WORD[m.relay_status]}</Chip> {m.relay_text}</>} />
        </section>
        <section className="it-section" aria-labelledby="mon-sess">
          <header><div><h2 id="mon-sess">Sessions</h2><p>Who is logged in. "Active now" = used in the last 15 minutes.</p></div>
            <label><span className="sr-only">Show</span><select value={which} onChange={e => setWhich(e.target.value)}>
              <option value="now">Active now</option><option value="all">All in the last 24 hours</option></select></label></header>
          <SortTable columns={sessionCols} rows={sessions} initial={{ key: 'last_seen', dir: -1 }} caption="Sessions" empty={which === 'now' ? 'Nobody is active right now.' : 'No session in the last 24 hours.'} />
        </section>
      </>}
      {ending && <SignOut s={ending} onClose={() => setEnding(null)} onDone={reload} />}
    </Page>
  );
}
