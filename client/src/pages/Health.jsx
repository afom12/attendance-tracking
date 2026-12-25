// System health (IT admin and administrator; the server refuses everyone else with 403).
// Where the chain office computer → reader → internet → punches → attendance is broken, in plain words, so IT
// does not have to go to the office computer and read logs\relay.log. The server works it all out (server/src/health.js);
// this page only shows it, refreshes it every minute, and copies a short report for support.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useLoad, usePrefs, Page, Icon, ErrorNote, Empty } from '../lib.jsx';
import '../health.css';

// Colour is never the only clue: every status also has a word and a mark.
const LOOK = {
  green: { word: 'Working', mark: '✓' },
  amber: { word: 'Check', mark: '!' },
  red: { word: 'Not working', mark: '✕' },
  grey: { word: 'Not known', mark: '?' },
};
const OVERALL = { green: 'All working', amber: 'Working, with things to check', red: 'Not working' };

function StatusPill({ status }) {
  const l = LOOK[status] || LOOK.grey;
  return <span className={'hs-pill hs-' + status}><b aria-hidden="true">{l.mark}</b>{l.word}</span>;
}

function Card({ c }) {
  return (
    <article className={'hs-card hs-' + c.status} aria-labelledby={'hs-' + c.key}>
      <header>
        <span className="hs-step" aria-hidden="true">{c.step}</span>
        <h2 id={'hs-' + c.key}>{c.title}</h2>
        <StatusPill status={c.status} />
      </header>
      <p className="hs-headline">{c.headline}</p>
      <dl className="hs-facts">{c.facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {c.key === 'punches' && c.unknown?.length > 0 && (
        <div className="hs-unknown">
          <strong>Fingerprint IDs not linked to any employee</strong>
          <ul>{c.unknown.map(u => <li key={u.fingerprint_id}><code>{u.fingerprint_id}</code> {u.punches} punch{u.punches === 1 ? '' : 'es'}</li>)}</ul>
          <Link to="/employees">Link these IDs to employees in Employees → Fingerprint ID <Icon name="arrow" /></Link>
        </div>
      )}
      <div className="hs-help">
        <p><span>What this means</span>{c.means}</p>
        <p className={c.status === 'red' || c.status === 'amber' ? 'hs-todo' : ''}><span>What to do</span>{c.todo}</p>
      </div>
    </article>
  );
}

// The short text for support: the line, each step, the latest events and log lines. The server has already
// removed passwords and keys from everything it sends.
function reportText(h, events, fmtStamp) {
  const lines = [
    'Trade Ethiopia Attendance — System health report',
    `Made: ${fmtStamp(h.generated_at)} (East Africa Time)`,
    `Summary: ${h.summary}`,
    '',
    ...h.cards.flatMap(c => [`${c.step}. ${c.title}: ${LOOK[c.status].word.toUpperCase()} — ${c.headline}`, ...c.facts.map(([k, v]) => `   ${k}: ${v}`)]),
    '',
    h.relay ? `Relay: version ${h.relay.version || '?'} on ${h.relay.host || '?'}, reader ${h.relay.reader_url || '?'}, last report ${fmtStamp(h.relay.report_at)}` : 'Relay: no report received (older relay version, or never installed).',
  ];
  if (events?.length) lines.push('', 'Latest events:', ...events.slice(0, 10).map(e => `- ${fmtStamp(e.at)}  ${e.message}`));
  if (h.log?.length) lines.push('', `Last relay log lines (as received ${fmtStamp(h.log_at)}):`, ...h.log);
  return lines.join('\n');
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* older browsers, or not allowed */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
  document.body.appendChild(ta); ta.select();
  const ok = document.execCommand('copy');
  ta.remove();
  return ok;
}

function Timeline({ kinds, reloadKey }) {
  const { fmtStamp } = usePrefs();
  const [kind, setKind] = useState('');
  const [search, setSearch] = useState('');
  const [typed, setTyped] = useState('');
  useEffect(() => { const id = setTimeout(() => setSearch(typed.trim()), 300); return () => clearTimeout(id); }, [typed]);
  const path = `/health/events?limit=200${kind ? '&kind=' + encodeURIComponent(kind) : ''}${search ? '&q=' + encodeURIComponent(search) : ''}`;
  const [events, , error] = useLoad(path, [reloadKey]);
  return (
    <section className="panel hs-timeline" aria-labelledby="hs-timeline">
      <header className="hs-section-head">
        <div><h2 id="hs-timeline">What happened</h2><p className="hint">Newest first, last 30 days.</p></div>
        <div className="hs-filters">
          <label><span className="sr-only">Type</span>
            <select value={kind} onChange={e => setKind(e.target.value)}>
              <option value="">All types</option>
              {Object.entries(kinds || {}).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select></label>
          <label><span className="sr-only">Search</span><input type="search" placeholder="Search" value={typed} onChange={e => setTyped(e.target.value)} /></label>
        </div>
      </header>
      <ErrorNote>{error}</ErrorNote>
      {events && !events.length && <Empty>{kind || search ? 'Nothing matches.' : 'Nothing has happened yet.'}</Empty>}
      {events?.length > 0 && <ol className="hs-events">{events.map(e => (
        <li key={e.id} className={'hs-ev hs-ev-' + e.level}>
          <time dateTime={e.at}>{fmtStamp(e.at)}</time>
          <span className="tag">{kinds?.[e.kind] || e.kind}</span>
          <p>{e.message}</p>
        </li>
      ))}</ol>}
    </section>
  );
}

export function SystemHealth() {
  const { fmtStamp } = usePrefs();
  const [h, reload, error] = useLoad('/health');
  const [tick, setTick] = useState(0);
  const [copied, setCopied] = useState(null);
  const timer = useRef(null);
  // Checked again every minute while the page is in front.
  useEffect(() => {
    const id = setInterval(() => { if (document.visibilityState === 'visible') { reload(); setTick(t => t + 1); } }, 60000);
    return () => clearInterval(id);
  }, [reload]);
  const refresh = () => { reload(); setTick(t => t + 1); };
  const copy = async () => {
    const events = await api('/health/events?limit=10').catch(() => []);
    const ok = await copyText(reportText(h, events, fmtStamp));
    setCopied(ok ? 'Copied. Paste it into an email or a message to support.' : 'Could not copy. Select the text in the log below instead.');
    clearTimeout(timer.current); timer.current = setTimeout(() => setCopied(null), 6000);
  };
  const reds = useMemo(() => (h?.cards || []).filter(c => c.status === 'red').length, [h]);
  return (
    <Page title="System health" wide
      hint="Where the chain from the office computer to attendance is broken, and what to do. Checked every minute."
      actions={<>
        <button className="quiet" onClick={refresh}><Icon name="refresh" />Check now</button>
        <button className="primary" onClick={copy} disabled={!h}><Icon name="file" />Copy report</button>
      </>}>
      <ErrorNote>{error}</ErrorNote>
      {copied && <p className="hs-copied" role="status">{copied}</p>}
      {!h && !error && <div className="skeleton" />}
      {h && <>
        <div className={'hs-summary hs-' + h.overall} role="status">
          <span className="hs-big" aria-hidden="true">{LOOK[h.overall].mark}</span>
          <div>
            <span className="hs-overall">{OVERALL[h.overall]}{reds > 1 ? ` · ${reds} steps red` : ''}</span>
            <strong>{h.summary}</strong>
            <small>Checked {fmtStamp(h.generated_at)}{h.in_working_hours ? '' : ' · outside working hours'}</small>
          </div>
        </div>

        <ol className="hs-chain" aria-label="Steps from the office computer to attendance">
          {h.cards.map(c => <li key={c.key}><Card c={c} /></li>)}
        </ol>

        <Timeline kinds={h.event_kinds} reloadKey={tick} />

        <section className="panel hs-log" aria-labelledby="hs-log">
          <header className="hs-section-head">
            <div><h2 id="hs-log">Last relay log lines</h2>
              <p className="hint">{h.log?.length ? `As received from ${h.relay?.host || 'the office computer'} ${fmtStamp(h.log_at)}. Passwords and keys are removed before they are sent.` : 'No log lines received yet: the office computer runs an older relay, or has never reported.'}</p></div>
          </header>
          {h.log?.length > 0 && <pre tabIndex={0}>{h.log.join('\n')}</pre>}
        </section>
      </>}
    </Page>
  );
}
