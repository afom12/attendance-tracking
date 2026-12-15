import { Link } from 'react-router-dom';
import { usePrefs, Icon, onBreak } from './lib.jsx';

// One colour language for every attendance status (Dashboard and Daily attendance): row stripe, board square,
// chip, chart. Each status also has a short mark and its name, so colour is never the only clue.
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
// The status to show: "On break" (today only) wins over the arrival status.
export const vis = (r, isToday = true) => isToday && onBreak(r) ? 'break' : r.status;

export function StatusChip({ status }) {
  return <span className={'status status-' + status}>{LOOK[status]?.label || status}</span>;
}

// The reader's last contact is more than two hours ago: the latest punches have not arrived yet.
export const readerBehind = coverage => !!coverage && Date.now() - new Date(coverage).getTime() > 2 * 3600e3;
export function ReaderBanner({ coverage, hr, children }) {
  const { fmtStamp } = usePrefs();
  if (!readerBehind(coverage)) return null;
  return <div className="reader-banner" role="status">
    <span className="ic"><Icon name="finger" /></span>
    <div className="grow"><strong>The fingerprint reader last sent punches {fmtStamp(coverage)}.</strong>
      <span>{children || <>Punches made since then have not reached the system yet. Those days show as <em>Waiting for reader</em>, not absent, and fill in by themselves once the reader is connected again.</>}</span></div>
    {hr && <Link className="button quiet" to="/settings?tab=Devices">Check the reader <Icon name="arrow" /></Link>}
  </div>;
}
