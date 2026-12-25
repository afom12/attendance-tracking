import { createContext, useContext, useEffect, useState, useCallback, useRef, useMemo } from 'react';

export const store = {
  get(k, d = '') { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
};
// The session lives in a cookie that scripts cannot read, so nothing secret is kept here.
// "signedIn" only remembers that a session was open, to show the login screen when it ends.
store.set('token', null);   // left by earlier versions

// ---------- Talking to the server, on a good or a bad connection ----------
// Every request has a time limit, so a page never waits for ever on a dead line: reading 20 s, saving 30 s
// (more for a large upload). A request that gets no answer (no connection, time limit) is a NetError; the
// page then keeps what it shows, the bar at the top says "Last updated 10:42 · reconnecting…", and the
// request is tried again a little later (useLoad). A save is never tried again by itself: the person sees
// "Not saved" and chooses to try again. Each save carries a random key, and the retry of the same save the
// same key, so the server saves it once even if the first try did arrive (server/src/once.js).
export class NetError extends Error { constructor(message) { super(message); this.network = true; } }
const READ_MS = 20000, WRITE_MS = 30000;

// The connection as the app sees it: 'ok', 'slow' (an answer has taken more than 6 s) or 'down'.
const conn = { state: 'ok', lastOk: null, pending: new Map(), subs: new Set() };
const tell = () => conn.subs.forEach(f => f());
const setConn = state => { if (conn.state !== state) { conn.state = state; tell(); } };
export function useConnection() {
  const [, redraw] = useState(0);
  useEffect(() => { const f = () => redraw(n => n + 1); conn.subs.add(f); return () => conn.subs.delete(f); }, []);
  return { state: conn.state, lastOk: conn.lastOk, offline: typeof navigator !== 'undefined' && navigator.onLine === false };
}
// Called when the connection works again, so pages that failed to load try at once.
export const onReconnect = f => { const g = () => conn.state === 'ok' && f(); conn.subs.add(g); return () => conn.subs.delete(g); };

// Random keys: crypto.randomUUID only exists on secure (https) pages, and the office server is plain http.
const randomKey = () => {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
};
// The key of a save that got no answer, kept for its retry: same address and same content = same save.
const unanswered = new Map();

export async function api(path, { method = 'GET', body } = {}) {
  const write = method !== 'GET';
  const text = body ? JSON.stringify(body) : undefined;
  const same = write && `${method} ${path} ${text || ''}`;
  const key = write && !path.startsWith('/auth/') ? unanswered.get(same) || randomKey() : null;
  const ctl = new AbortController(), id = Symbol();
  const limit = write ? WRITE_MS + (text ? Math.ceil(text.length / 10000) * 1000 : 0) : READ_MS;
  const timer = setTimeout(() => ctl.abort(), limit);
  const slow = setTimeout(() => setConn(conn.state === 'down' ? 'down' : 'slow'), 6000);
  conn.pending.set(id, Date.now());
  let res;
  try {
    res = await fetch('/api' + path, {
      method, credentials: 'same-origin', signal: ctl.signal, body: text,
      headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
    });
  } catch {
    if (key) unanswered.set(same, key);
    setConn('down');
    throw new NetError(write
      ? 'Not saved: the connection dropped before the server answered. Try again (it will not be saved twice).'
      : 'Cannot reach the attendance system. Check the internet connection; this page tries again by itself.');
  } finally { clearTimeout(timer); clearTimeout(slow); conn.pending.delete(id); }
  // An answer came, so the connection works (even if the answer is a refusal).
  conn.lastOk = Date.now();
  setConn(conn.pending.size && [...conn.pending.values()].some(t => Date.now() - t > 6000) ? 'slow' : 'ok');
  if (key && res.status >= 500) unanswered.set(same, key); else if (key) unanswered.delete(same);
  if (res.status === 401 && path !== '/auth/login' && store.get('signedIn')) { store.set('signedIn', null); window.location.reload(); }
  const json = (res.headers.get('content-type') || '').includes('application/json');
  const data = json ? await res.json().catch(() => ({})) : {};
  if (!res.ok) throw new Error(data.error ? (write && res.status >= 500 ? `Not saved: ${data.error} Try again.` : data.error) : res.status === 404
    ? 'The server does not know this request. If the system was just updated, restart the server.'
    : res.status === 429 ? 'Too many requests. Wait a few minutes and try again.'
    : res.status >= 500 ? (write ? 'Not saved: the server had a problem. Try again (it will not be saved twice).' : 'The server had a problem answering. Try again in a moment.')
    : `Request failed (${res.status})`);
  // An HTML page instead of data means the request never reached the API (an old server or a wrong address).
  if (!json) throw new Error('The server answered with a web page instead of data. Restart the server so it has the latest version.');
  return data;
}
// Load data for a page; returns [data, reload, error]. When the connection fails, the page keeps showing what it
// last had (the bar at the top says so) and tries again after 2, 4, 8 … up to 60 seconds, and at once when the
// connection or the window comes back. Only a page that never loaded shows the error.
export function useLoad(path, deps = []) {
  const [state, setState] = useState({ data: null, error: null });
  const retry = useRef({ timer: null, wait: 2000, failed: false });
  const reload = useCallback(() => {
    if (!path) return;
    const r = retry.current;
    clearTimeout(r.timer);
    api(path).then(data => { r.failed = false; r.wait = 2000; setState({ data, error: null }); })
      .catch(e => {
        if (!e.network) return setState({ data: null, error: e.message });
        r.failed = true;
        setState(s => ({ data: s.data, error: s.data ? null : e.message }));
        r.timer = setTimeout(reload, r.wait);
        r.wait = Math.min(r.wait * 2, 60000);
      });
  }, [path]);
  useEffect(reload, [reload, ...deps]);
  useEffect(() => {
    const again = () => { if (retry.current.failed && document.visibilityState === 'visible') { retry.current.wait = 2000; reload(); } };
    const off = onReconnect(again);
    window.addEventListener('online', again); document.addEventListener('visibilitychange', again);
    return () => { off(); clearTimeout(retry.current.timer); window.removeEventListener('online', again); document.removeEventListener('visibilitychange', again); };
  }, [reload]);
  return [state.data, reload, state.error];
}

// Live updates for pages that show today (Dashboard, Daily attendance). Every 15 seconds the page asks the server a
// tiny question, "has anything changed?" (GET /live/version), and reloads its data only when the answer moves: a
// punch arrived or HR changed something. A reload also happens every 5 minutes, because some statuses change with
// the clock alone (someone becomes late). Nothing is asked while the window is hidden (another tab, minimised);
// when it is shown again it asks at once.
export function useLive(onChange, { every = 15000, fullEvery = 300000 } = {}) {
  const cb = useRef(onChange);
  cb.current = onChange;
  useEffect(() => {
    let last = null, lastFull = Date.now(), timer = null, busy = false, gone = false;
    const visible = () => document.visibilityState === 'visible';
    const check = async () => {
      clearTimeout(timer);
      if (gone || busy || !visible()) return;
      busy = true;
      try {
        const v = await api('/live/version');
        const changed = last !== null && v.version !== last, due = Date.now() - lastFull >= fullEvery;
        last = v.version;
        if (changed || due) { lastFull = Date.now(); cb.current(); }
      } catch { /* not reachable now: the page keeps what it shows and the next check tries again */ }
      busy = false;
      if (!gone && visible()) timer = setTimeout(check, every);
    };
    const onShow = () => (visible() ? check() : clearTimeout(timer));
    document.addEventListener('visibilitychange', onShow);
    check();
    return () => { gone = true; clearTimeout(timer); document.removeEventListener('visibilitychange', onShow); };
  }, [every, fullEvery]);
}

// ---------- Language, Ethiopian calendar and Ethiopian clock ----------
const AM = {
  'Home': 'መነሻ', 'My attendance': 'የእኔ መገኘት', 'My leave': 'የእኔ ፈቃድ', 'Team today': 'የዛሬ ቡድን', 'Daily attendance': 'የዕለት መገኘት',
  'Approvals': 'ማጽደቂያዎች', 'Exceptions': 'ልዩ ሁኔታዎች', 'Employees': 'ሠራተኞች', 'Leave calendar': 'የፈቃድ ቀን መቁጠሪያ',
  'Reports': 'ሪፖርቶች', 'Settings': 'ቅንብሮች', 'Log out': 'ውጣ', 'Log in': 'ግባ', 'Password': 'የይለፍ ቃል',
  'Employee ID or email': 'የሠራተኛ መለያ ወይም ኢሜይል', 'Present': 'ተገኝቷል', 'Late': 'ዘግይቷል', 'Absent': 'ቀሪ',
  'On leave': 'በፈቃድ ላይ', 'Holiday': 'በዓል', 'Half day': 'ግማሽ ቀን', 'Not in yet': 'ገና አልገባም', 'Day off': 'የዕረፍት ቀን',
  'Extra day': 'ተጨማሪ ቀን', 'Check-in': 'መግቢያ', 'Check-out': 'መውጫ', 'Date': 'ቀን', 'Status': 'ሁኔታ',
  'Request leave': 'ፈቃድ ጠይቅ', 'Approve': 'አጽድቅ', 'Reject': 'ውድቅ አድርግ', 'Save': 'አስቀምጥ', 'Cancel': 'ሰርዝ',
  'Reason': 'ምክንያት', 'Department': 'ክፍል', 'Name': 'ስም', 'Today': 'ዛሬ', 'Remaining': 'የቀረ', 'Days': 'ቀናት',
  'This month': 'በዚህ ወር', 'Days worked': 'የሠሩ ቀናት', 'Leave balance': 'የፈቃድ ቀሪ', 'Notifications': 'ማሳወቂያዎች',
  'Hours worked': 'የሥራ ሰዓት', 'From': 'ከ', 'To': 'እስከ', 'Leave type': 'የፈቃድ ዓይነት', 'Request correction': 'እርማት ጠይቅ',
  'Check in by phone': 'በስልክ ግባ', 'Change password': 'የይለፍ ቃል ቀይር', 'Pending': 'በመጠባበቅ ላይ',
  'Approved': 'ጸድቋል', 'Rejected': 'ውድቅ ተደርጓል', 'Cancelled': 'ተሰርዟል', 'Audit log': 'የኦዲት መዝገብ',
  // Roles
  'Employee': 'ሠራተኛ', 'Supervisor': 'ተቆጣጣሪ', 'HR officer': 'የሰው ሀብት ባለሙያ', 'IT admin': 'የአይቲ አስተዳዳሪ',
  'Administrator': 'የሥርዓት አስተዳዳሪ', 'Management': 'ማኔጅመንት', 'Role': 'ሚና',
  'Local time': 'የአካባቢ ሰዓት', 'This computer': 'ይህ ኮምፒውተር',
  'Forgot your password? Ask IT to reset it.': 'የይለፍ ቃልዎን ረስተዋል? አዲስ እንዲያዘጋጅልዎ የአይቲ ክፍሉን ይጠይቁ።',
  'User management': 'የተጠቃሚዎች አስተዳደር', 'Monitor': 'ክትትል', 'System health': 'የሥርዓቱ ጤንነት',
  // Weekdays: t(WEEKDAYS[n]) gives the day in the chosen language on any page.
  'Monday': 'ሰኞ', 'Tuesday': 'ማክሰኞ', 'Wednesday': 'ረቡዕ', 'Thursday': 'ሐሙስ', 'Friday': 'ዓርብ', 'Saturday': 'ቅዳሜ', 'Sunday': 'እሑድ',
};
const ET_MONTHS = ['Meskerem', 'Tikimt', 'Hidar', 'Tahsas', 'Tir', 'Yekatit', 'Megabit', 'Miyazya', 'Ginbot', 'Sene', 'Hamle', 'Nehase', 'Pagume'];
const ET_MONTHS_AM = ['መስከረም', 'ጥቅምት', 'ኅዳር', 'ታኅሣሥ', 'ጥር', 'የካቲት', 'መጋቢት', 'ሚያዝያ', 'ግንቦት', 'ሰኔ', 'ሐምሌ', 'ነሐሴ', 'ጳጉሜን'];
const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// Gregorian 'YYYY-MM-DD' -> Ethiopian { year, month (1-13), day }
export function toEthiopian(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const a = Math.floor((14 - m) / 12), yy = y + 4800 - a, mm = m + 12 * a - 3;
  const jdn = d + Math.floor((153 * mm + 2) / 5) + 365 * yy + Math.floor(yy / 4) - Math.floor(yy / 100) + Math.floor(yy / 400) - 32045;
  const r = (jdn - 1723856) % 1461, n = (r % 365) + 365 * Math.floor(r / 1460);
  return { year: 4 * Math.floor((jdn - 1723856) / 1461) + Math.floor(r / 365) - Math.floor(r / 1460), month: Math.floor(n / 30) + 1, day: (n % 30) + 1 };
}
// A timestamp shown in East Africa Time, whatever the device's own time zone is.
const eat = ts => new Date(new Date(ts).getTime() + 3 * 36e5);
export const minToHHMM = m => m == null ? '' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
// Search text: lower case, and runs of spaces read as one. Some names are stored with two spaces,
// which a page shows as one; without this, typing the name as shown would find nobody.
export const fold = v => String(v ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
export const hours = min => (Math.round(min / 6) / 10).toFixed(1);

// Roles, in the order they are offered. The label is translated with t() where it is shown.
export const ROLE_LABEL = { employee: 'Employee', supervisor: 'Supervisor', hr: 'HR officer', it_admin: 'IT admin', management: 'Management', admin: 'Administrator' };
// Who does what (the server enforces the same split, util.js): HR work, technical work, and both for the administrator.
export const isHrRole = u => ['hr', 'admin'].includes(u?.role);
export const isTechRole = u => ['it_admin', 'admin'].includes(u?.role);

const Prefs = createContext(null);
export function PrefsProvider({ children }) {
  const [lang, setLangState] = useState(store.get('lang', 'en'));
  const [eth, setEthState] = useState(store.get('eth', '0') === '1');
  const setLang = v => { store.set('lang', v); setLangState(v); };
  const setEth = v => { store.set('eth', v ? '1' : '0'); setEthState(v); };
  // The Amharic font (about 200 KB) is downloaded only for someone who reads the app in Amharic. In English the
  // few Amharic words (the language button, the Ethiopian clock) use the font the computer already has.
  useEffect(() => { if (lang === 'am') import('@fontsource-variable/noto-sans-ethiopic'); }, [lang]);
  // Theme: 'light' or 'dark' when chosen, otherwise follow the device.
  const [theme, setThemeState] = useState(store.get('theme', ''));
  useEffect(() => { if (theme) document.documentElement.dataset.theme = theme; else delete document.documentElement.dataset.theme; }, [theme]);
  // Follow the device live when no theme is chosen (for example when the phone switches to dark at night).
  const media = typeof matchMedia !== 'undefined' ? matchMedia('(prefers-color-scheme: dark)') : null;
  const [deviceDark, setDeviceDark] = useState(!!media?.matches);
  useEffect(() => { if (!media) return; const on = e => setDeviceDark(e.matches); media.addEventListener('change', on); return () => media.removeEventListener('change', on); }, []);
  const isDark = theme ? theme === 'dark' : deviceDark;
  const setTheme = v => { store.set('theme', v || null); setThemeState(v || ''); };   // 'light', 'dark' or '' for the device
  const toggleTheme = () => setTheme(isDark ? 'light' : 'dark');
  const t = s => (lang === 'am' && AM[s]) || s;
  const fmtDate = iso => {
    if (!iso) return '';
    iso = String(iso).slice(0, 10);
    // Short weekday: 'Mon' in English; Amharic day names are short already and are not cut.
    const day = WEEKDAYS[new Date(iso + 'T00:00:00Z').getUTCDay()], wd = lang === 'am' ? t(day) : day.slice(0, 3);
    if (eth) { const e = toEthiopian(iso); return `${wd} ${e.day} ${(lang === 'am' ? ET_MONTHS_AM : ET_MONTHS)[e.month - 1]} ${e.year}`; }
    const [y, m, d] = iso.split('-').map(Number);
    return `${wd} ${d} ${EN_MONTHS[m - 1]} ${y}`;
  };
  const clock = min => {
    if (min == null) return '—';
    const h = Math.floor(min / 60), mm = String(min % 60).padStart(2, '0');
    if (!eth) return `${String(h).padStart(2, '0')}:${mm}`;
    const night = h < 6 || h >= 18;                       // Ethiopian clock: 6:00 international = 12:00
    return `${((h + 6) % 12) || 12}:${mm} ${night ? (lang === 'am' ? 'ማታ' : 'night') : (lang === 'am' ? 'ቀን' : 'day')}`;
  };
  const fmtTime = ts => { if (!ts) return '—'; const d = eat(ts); return clock(d.getUTCHours() * 60 + d.getUTCMinutes()); };
  const fmtStamp = ts => ts ? `${fmtDate(eat(ts).toISOString())} ${fmtTime(ts)}` : '—';
  return <Prefs.Provider value={{ lang, setLang, eth, setEth, theme, setTheme, isDark, toggleTheme, t, fmtDate, fmtTime, fmtStamp, clock }}>{children}</Prefs.Provider>;
}
export const usePrefs = () => useContext(Prefs);
export const todayISO = () => eat(Date.now()).toISOString().slice(0, 10);
export const nowMin = () => { const d = eat(Date.now()); return d.getUTCHours() * 60 + d.getUTCMinutes(); };
export const minOf = ts => { if (!ts) return null; const d = eat(ts); return d.getUTCHours() * 60 + d.getUTCMinutes(); };

// A day's break in words: "break 12:31–13:29", "on break since 12:35" (no return yet, still at work),
// "went out 11:43, no return punched", plus how long it ran over the scheduled break. Empty when none.
export function breakText(r, fmtTime) {
  if (!r?.break_out) return '';
  const over = r.long_break_min > 0 ? ` (${r.long_break_min} min over)` : '';
  if (r.break_in) return `break ${fmtTime(r.break_out)}–${fmtTime(r.break_in)}${over}`;
  return r.check_out ? `went out ${fmtTime(r.break_out)}, no return punched` : `on break since ${fmtTime(r.break_out)}`;
}
export const onBreak = r => !!r?.break_out && !r.break_in && !r.check_out;

// ---------- Small shared pieces ----------
export const STATUS = {
  present: 'Present', late: 'Late', half_day: 'Half day', absent: 'Absent', leave: 'On leave', holiday: 'Holiday',
  not_in: 'Not in yet', off: 'Day off', extra: 'Extra day', no_data: 'Waiting for reader data',
  pending: 'Pending', approved: 'Approved', rejected: 'Rejected', cancelled: 'Cancelled',
};
// A day's exception (attendance.flag), in words. The Exceptions page explains each one in full.
export const FLAG_TEXT = {
  missing_in: 'No arrival recorded', missing_out: 'No departure recorded', missing_break_out: 'No break-out recorded',
  missing_break_in: 'No break-in recorded', missing_break: 'No break punches', conflicting_punches: 'Punches differ from the correction',
  unscheduled: 'Not a working day', field: 'Recorded outside the office', long_day: 'Unusually long day', short_day: 'Unusually short day',
  night_punch: 'Punch at night',
};
export function Chip({ status }) {
  const { t } = usePrefs();
  return <span className={'status status-' + status}>{t(STATUS[status] || status)}</span>;
}
export function Avatar({ name = '' }) {
  const parts = name.trim().split(/\s+/);
  const hue = [...name].reduce((n, c, i) => n + c.charCodeAt(0) * (i + 3), 0) % 5;
  return <span className={'avatar hue-' + hue} aria-hidden="true">{(parts[0]?.[0] || '') + (parts[1]?.[0] || '')}</span>;
}
// Line icons, drawn on a 24px grid. One stroke weight everywhere so the set reads as one family.
const ICONS = {
  edit: <><path d="M4 20h4L19 9l-4-4L4 16z" /><path d="M13.5 6.5l4 4" /></>,
  refresh: <><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 4v7h-7" /></>,
  lock: <><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>,
  file: <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5" /></>,
  home: <><path d="M3 10.5 12 3l9 7.5" /><path d="M5 9.5V21h14V9.5" /><path d="M9.5 21v-6h5v6" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  sun: <><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>,
  moon: <path d="M20.5 13.5A8.5 8.5 0 1 1 10.5 3.5a6.5 6.5 0 0 0 10 10z" />,
  bell: <><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></>,
  users: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0" /><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8" /><path d="M18 14.2a6.5 6.5 0 0 1 3.5 5.8" /></>,
  check: <><circle cx="12" cy="12" r="9" /><path d="m8 12.5 2.8 2.8L16.5 9.5" /></>,
  calendar: <><rect x="3" y="4.5" width="18" height="16.5" rx="2.5" /><path d="M3 9.5h18M8 2.5v4M16 2.5v4" /></>,
  alert: <><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /><path d="M12 9v4M12 17h.01" /></>,
  id: <><rect x="3" y="4" width="18" height="16" rx="2.5" /><circle cx="9" cy="10.5" r="2.5" /><path d="M5.5 16.5a3.5 3.5 0 0 1 7 0M15 9h3M15 13h3" /></>,
  chart: <><path d="M3 3v18h18" /><path d="M8 17v-5M12.5 17V8M17 17v-8" /></>,
  sliders: <><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12" /><circle cx="16" cy="6" r="2" /><circle cx="10" cy="12" r="2" /><circle cx="18" cy="18" r="2" /></>,
  logout: <><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" /><path d="m16 17 5-5-5-5M21 12H9" /></>,
  globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></>,
  key: <><circle cx="7.5" cy="15.5" r="4.5" /><path d="m10.7 12.3 9.8-9.8M17 6l3 3M14.5 8.5l2 2" /></>,
  menu: <path d="M4 6h16M4 12h16M4 18h16" />,
  x: <path d="M18 6 6 18M6 6l12 12" />,
  plus: <path d="M12 5v14M5 12h14" />,
  download: <path d="M12 3v12m0 0-4.5-4.5M12 15l4.5-4.5M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />,
  phone: <><rect x="6" y="2.5" width="12" height="19" rx="2.5" /><path d="M11 18h2" /></>,
  plane: <path d="M17.8 19.2 16 11l3.5-3.5C21 6 21.5 4 21 3c-1-.5-3 0-4.5 1.5L13 8 4.8 6.2c-.5-.1-.9.1-1.1.5l-.3.5c-.2.5-.1 1 .3 1.3L9 12l-2 3H4l-1 1 3 2 2 3 1-1v-3l3-2 3.5 5.3c.3.4.8.5 1.3.3l.5-.2c.4-.3.6-.7.5-1.2z" />,
  trend: <><path d="m3 17 6-6 4 4 8-8" /><path d="M15 7h6v6" /></>,
  hourglass: <><path d="M6 2h12M6 22h12M7 2v4a5 5 0 0 0 10 0V2M7 22v-4a5 5 0 0 1 10 0v4" /></>,
  finger: <><path d="M12 11v3a8 8 0 0 1-1.6 4.8" /><path d="M8.5 7.6A5 5 0 0 1 17 11v1.5" /><path d="M7 11a5 5 0 0 1 .3-1.7" /><path d="M7 14.5c0 1.6-.4 3-1.2 4.2" /><path d="M15.2 15.5a13 13 0 0 1-1.1 4.3" /><path d="M4.6 8.4a9 9 0 0 1 15.6.6" /><path d="M20.6 13a14 14 0 0 1-.4 3" /></>,
  grid: <><rect x="3" y="3" width="7.5" height="9" rx="2" /><rect x="13.5" y="3" width="7.5" height="5" rx="2" /><rect x="13.5" y="11" width="7.5" height="10" rx="2" /><rect x="3" y="15" width="7.5" height="6" rx="2" /></>,
  eye: <><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>,
  eyeOff: <><path d="M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-2.6 3.5M6.6 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.7 9.7 0 0 0 5.4-1.6" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2M3 3l18 18" /></>,
  monitor: <><rect x="2.5" y="4" width="19" height="13" rx="2" /><path d="M8 21h8M12 17v4" /></>,
  arrow: <path d="M5 12h14M13 6l6 6-6 6" />,
  pulse: <path d="M3 12h4l2.5-6 4 12 2.5-6H21" />,
};
export const Icon = ({ name }) => <svg className="i" viewBox="0 0 24 24" aria-hidden="true">{ICONS[name]}</svg>;
// A number with a label, for dashboards. Pass onClick to make it a filter.
export function Stat({ label, value, unit, sub, icon, tone, on, onClick }) {
  const body = <>
    <span className="top">{label}{icon && <span className="ic"><Icon name={icon} /></span>}</span>
    <span className="value">{value}{unit && <small>{unit}</small>}</span>
    {sub && <span className="sub">{sub}</span>}
  </>;
  const cls = 'stat' + (tone ? ' ' + tone : '') + (on ? ' on' : '');
  return onClick ? <button className={cls} onClick={onClick} aria-pressed={!!on}>{body}</button> : <div className={cls}>{body}</div>;
}
export const Brand = () => (
  <div className="brand"><span className="mark"><img src="/icon-96.png" alt="" width="96" height="96" /></span><span><b>Trade Ethiopia</b><span>Attendance</span></span></div>
);

// A panel that slides in from the right: one task at a time, the list stays visible behind it.
export function Drawer({ title, subtitle, avatar, onClose, children }) {
  useEffect(() => {
    const onKey = e => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="overlay side" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="drawer" role="dialog" aria-modal="true" aria-label={title}>
        <header><div className="who">{avatar && <Avatar name={avatar} />}<div><h2>{title}</h2>{subtitle && <p className="hint">{subtitle}</p>}</div></div><button className="icon" onClick={onClose} aria-label="Close"><Icon name="x" /></button></header>
        {children}
      </div>
    </div>
  );
}
export const Tabs = ({ tabs, value, onChange }) => (
  <div className="tabs" role="tablist">{tabs.map(x => <button key={x} role="tab" aria-selected={value === x} className={value === x ? 'on' : ''} onClick={() => onChange(x)}>{x}</button>)}</div>
);
export function Page({ title, hint, actions, wide, children }) {
  return (
    <section className={'page' + (wide ? ' wide' : '')}>
      <header className="page-head">
        <div><h1>{title}</h1>{hint && <p className="hint">{hint}</p>}</div>
        {actions && <div className="actions">{actions}</div>}
      </header>
      {children}
    </section>
  );
}
export function Modal({ title, onClose, children }) {
  useEffect(() => {
    const onKey = e => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="overlay" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
        <header><h2>{title}</h2><button className="icon" onClick={onClose} aria-label="Close"><Icon name="x" /></button></header>
        {children}
      </div>
    </div>
  );
}
// A password box with an eye button to show or hide what is typed.
export function PasswordInput({ value, onChange, ...rest }) {
  const [shown, setShown] = useState(false);
  return (
    <span className="pw">
      <input {...rest} type={shown ? 'text' : 'password'} value={value} onChange={onChange} autoCapitalize="off" autoCorrect="off" spellCheck={false} />
      <button type="button" className="pw-eye" onClick={() => setShown(!shown)} aria-label={shown ? 'Hide password' : 'Show password'} aria-pressed={shown} title={shown ? 'Hide password' : 'Show password'}>
        <Icon name={shown ? 'eyeOff' : 'eye'} />
      </button>
    </span>
  );
}
// Light, dark, or whatever the device uses.
export function ThemePicker() {
  const { theme, setTheme } = usePrefs();
  const opts = [['light', 'sun', 'Light'], ['dark', 'moon', 'Dark'], ['', 'monitor', 'Device']];
  return (
    <div className="theme-pick" role="radiogroup" aria-label="Screen theme">
      {opts.map(([v, icon, label]) => <button key={label} type="button" role="radio" aria-checked={theme === v} className={theme === v ? 'on' : ''} onClick={() => setTheme(v)}><Icon name={icon} />{label}</button>)}
    </div>
  );
}
export const Field = ({ label, children, wide }) => <label className={'field' + (wide ? ' wide' : '')}><span>{label}</span>{children}</label>;
export const ErrorNote = ({ children }) => children ? <p className="error" role="alert">{children}</p> : null;
export const Empty = ({ children }) => <p className="empty">{children}</p>;
// Runs an action, shows its error, and tells the caller when it worked. A second press while the first is still
// running does nothing (a double click, or an impatient press on a slow line, never sends the save twice).
export function useAction() {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const run = async fn => {
    if (running.current) return false;
    running.current = true; setError(''); setBusy(true);
    try { await fn(); return true; } catch (e) { setError(e.message); return false; } finally { running.current = false; setBusy(false); }
  };
  return { error, busy, run, setError };
}

// The bar at the top of every page when the connection is slow or lost. It says when the data on screen was last
// fresh, so nobody mistakes old figures for current ones, and it keeps checking (2, 4, 8 … 60 s, and at once when
// the computer reports it is back online or the window is shown again). Words, not only a colour.
export function ConnectionBanner() {
  const { state, lastOk, offline } = useConnection();
  const { fmtTime } = usePrefs();
  useEffect(() => {
    if (state !== 'down') return;
    let wait = 2000, timer = null, gone = false;
    const probe = () => {
      clearTimeout(timer);
      if (gone) return;
      api('/live/version').catch(() => { if (!gone) { timer = setTimeout(probe, wait); wait = Math.min(wait * 2, 60000); } });
    };
    const now = () => { wait = 2000; if (document.visibilityState === 'visible') probe(); };
    timer = setTimeout(probe, wait);
    window.addEventListener('online', now); document.addEventListener('visibilitychange', now);
    return () => { gone = true; clearTimeout(timer); window.removeEventListener('online', now); document.removeEventListener('visibilitychange', now); };
  }, [state]);
  if (state === 'ok') return null;
  const when = lastOk ? `Last updated ${fmtTime(lastOk)}` : 'Not loaded yet';
  return (
    <p className={'conn conn-' + state} role="status">
      <Icon name={state === 'down' ? 'alert' : 'clock'} />
      {state === 'down'
        ? <span><b>{offline ? 'No internet connection' : 'Connection lost'}</b> · {when} · reconnecting…</span>
        : <span><b>Slow connection</b> · still loading, what you see stays on screen</span>}
    </p>
  );
}

// ---------- Sidebar clock ----------
// The time in the company's time zone (from /setup: the zone attendance is recorded in), not the computer's,
// so everyone sees the same clock the punches are judged by. All formatting is Intl with that zone named, so
// no offset is written here. With the Ethiopian date and time switched on it shows those, like every other
// time in the app. It keeps its own state: one tick re-renders this card only, never the page around it.
function useSecondTick(on) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    let timer = null, start = null;
    const stop = () => { clearTimeout(start); clearInterval(timer); start = timer = null; };
    // One interval, started on a whole second so the seconds change together with the computer's clock.
    const run = () => { stop(); setNow(Date.now()); start = setTimeout(() => { setNow(Date.now()); timer = setInterval(() => setNow(Date.now()), 1000); }, 1000 - (Date.now() % 1000)); };
    // Nothing ticks while the window is hidden; it catches up at once when it is shown again.
    const onShow = () => (document.hidden ? stop() : run());
    if (!document.hidden) run();
    document.addEventListener('visibilitychange', onShow);
    return () => { stop(); document.removeEventListener('visibilitychange', onShow); };
  }, [on]);
  return now;
}
// The sidebar is a slide-in drawer on small screens; the clock is left out there (and does not tick).
function useWide(query = '(min-width: 901px)') {
  const mq = typeof matchMedia !== 'undefined' ? matchMedia(query) : null;
  const [wide, setWide] = useState(!!mq?.matches);
  useEffect(() => { if (!mq) return; const on = e => setWide(e.matches); mq.addEventListener('change', on); return () => mq.removeEventListener('change', on); }, [query]);
  return wide;
}
export function SidebarClock() {
  const { eth, lang, t } = usePrefs();
  const [tz, setTz] = useState(null);
  useEffect(() => { api('/setup').then(s => setTz(s?.timezone || null)).catch(() => {}); }, []);
  const wide = useWide();
  const now = useSecondTick(!!tz && wide);
  const f = useMemo(() => {
    if (!tz) return null;
    try {
      const loc = lang === 'am' ? 'am-ET' : 'en-GB';
      return {
        parts: new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }),
        zone: new Intl.DateTimeFormat(loc, { timeZone: tz, timeZoneName: 'long' }),
        offset: new Intl.DateTimeFormat('en-GB', { timeZone: tz, timeZoneName: 'shortOffset' }),
        here: Intl.DateTimeFormat().resolvedOptions().timeZone,
        hereOffset: new Intl.DateTimeFormat('en-GB', { timeZoneName: 'shortOffset' }),
      };
    } catch { return null; }   // an unknown zone name: no clock rather than a wrong one
  }, [tz, lang]);
  if (!f || !wide) return null;
  const p = Object.fromEntries(f.parts.formatToParts(now).map(x => [x.type, x.value]));
  const iso = `${p.year}-${p.month}-${p.day}`, h = +p.hour, ms = `${p.minute}:${p.second}`;
  const name = x => x.formatToParts(now).find(y => y.type === 'timeZoneName')?.value || '';
  const weekday = t(WEEKDAYS[new Date(iso + 'T00:00:00Z').getUTCDay()]);
  let time, part = '', date;
  if (eth) {
    // Ethiopian clock: 6:00 international = 12:00; the same rule and words as fmtTime.
    time = `${((h + 6) % 12) || 12}:${ms}`;
    part = h < 6 || h >= 18 ? (lang === 'am' ? 'ማታ' : 'night') : (lang === 'am' ? 'ቀን' : 'day');
    const e = toEthiopian(iso);
    date = `${weekday}, ${e.day} ${(lang === 'am' ? ET_MONTHS_AM : ET_MONTHS)[e.month - 1]} ${e.year}`;
  } else {
    time = `${p.hour}:${ms}`;
    date = `${weekday}, ${+p.day} ${EN_MONTHS[+p.month - 1]} ${p.year}`;
  }
  const offset = name(f.offset), hereOffset = name(f.hereOffset);
  return (
    <div className="side-clock" role="group" aria-label={t('Local time')}>
      <p className="lbl"><Icon name="clock" />{t('Local time')}</p>
      <time dateTime={`${iso}T${p.hour}:${ms}`}>{time}{part && <small> {part}</small>}</time>
      <p className="date">{date}</p>
      <p className="zone"><i aria-hidden="true" />{name(f.zone)} · {offset}</p>
      {hereOffset !== offset && <p className="here">{t('This computer')}: {f.here}</p>}
    </div>
  );
}
