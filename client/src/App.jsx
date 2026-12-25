import { Component, Suspense, lazy, useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { api, store, usePrefs, Field, ErrorNote, useAction, Avatar, Modal, Icon, Brand, PasswordInput, ThemePicker, ConnectionBanner, ROLE_LABEL, SidebarClock } from './lib.jsx';

// Each page is its own small download, fetched the first time it is opened, so the first visit on a slow line
// does not wait for screens the person may never open. A download that fails (a dropped connection) is tried
// twice more before the page says so.
const page = (get, name = 'default') => lazy(async () => {
  for (let i = 0; ; i++) {
    try { const m = await get(); return { default: m[name] }; }
    catch (e) { if (i >= 2) throw e; await new Promise(r => setTimeout(r, 1500 * (i + 1))); }
  }
});
const Home = page(() => import('./pages/Home.jsx'));
const MyAttendance = page(() => import('./pages/Mine.jsx'), 'MyAttendance');
const MyLeave = page(() => import('./pages/Mine.jsx'), 'MyLeave');
const TeamToday = page(() => import('./pages/Team.jsx'), 'TeamToday');
const Approvals = page(() => import('./pages/Approvals.jsx'), 'Approvals');
const Exceptions = page(() => import('./pages/Exceptions.jsx'), 'Exceptions');
const Employees = page(() => import('./pages/Employees.jsx'));
const Reports = page(() => import('./pages/Reports.jsx'), 'Reports');
const LeaveCalendar = page(() => import('./pages/Reports.jsx'), 'LeaveCalendar');
const Settings = page(() => import('./pages/Settings.jsx'));
const Notifications = page(() => import('./pages/Notifications.jsx'));
const Person = page(() => import('./pages/Person.jsx'));
const Dashboard = page(() => import('./pages/Dashboard.jsx'));
const SystemHealth = page(() => import('./pages/Health.jsx'), 'SystemHealth');
const UserManagement = page(() => import('./pages/Users.jsx'), 'UserManagement');
const Monitor = page(() => import('./pages/Monitor.jsx'), 'Monitor');

// A page that could not be downloaded (no connection, or the system was updated while the page was open) shows a
// message with a button instead of a blank screen.
class PageGuard extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidUpdate(prev) { if (prev.at !== this.props.at && this.state.failed) this.setState({ failed: false }); }
  render() {
    if (!this.state.failed) return this.props.children;
    return <section className="page"><ErrorNote>This page could not be loaded. Check the internet connection, then try again.</ErrorNote>
      <p><button className="primary" onClick={() => window.location.reload()}>Try again</button></p></section>;
  }
}
const PageSkeleton = () => <section className="page wide"><div className="skeleton" /></section>;
const Waiting = ({ children }) => <main className="page-wait"><Brand /><p role="status">{children}</p></main>;

// IT admin sees what HR sees (STAFF) but decides nothing (not in DECIDE); the server enforces the same.
const TEAM = ['supervisor', 'hr', 'it_admin', 'admin', 'management'], DECIDE = ['supervisor', 'hr', 'admin', 'management'], STAFF = ['hr', 'it_admin', 'admin'];
// The IT pages are for IT only (the server refuses everyone else). HR keeps the reader banner on the Dashboard.
const TECH = ['it_admin', 'admin'];
const NAV = [
  { group: 'Overview', items: [{ to: '/', label: 'Dashboard', icon: 'grid', roles: TEAM }] },
  { group: 'Me', items: [
    { to: '/', label: 'Home', icon: 'home', notRoles: TEAM, personal: true },
    { to: '/me', label: 'My day', icon: 'home', roles: TEAM, personal: true },
    { to: '/attendance', label: 'My attendance', icon: 'clock', personal: true },
    { to: '/leave', label: 'My leave', icon: 'plane', personal: true },
    { to: '/notifications', label: 'Notifications', icon: 'bell', count: 'notifications' }] },
  { group: 'Team', items: [
    { to: '/team', label: 'Daily attendance', icon: 'users', roles: TEAM },
    { to: '/approvals', label: 'Approvals', icon: 'check', roles: DECIDE, count: 'approvals' },
    { to: '/leave-calendar', label: 'Leave calendar', icon: 'calendar', roles: TEAM }] },
  { group: 'HR', items: [
    { to: '/exceptions', label: 'Exceptions', icon: 'alert', roles: STAFF, count: 'exceptions' },
    { to: '/employees', label: 'Employees', icon: 'id', roles: STAFF, count: 'people' },
    { to: '/reports', label: 'Reports', icon: 'chart', roles: TEAM },
    { to: '/settings', label: 'Settings', icon: 'sliders', roles: STAFF }] },
  { group: 'IT', items: [
    { to: '/users', label: 'User management', icon: 'key', roles: TECH },
    { to: '/monitor', label: 'Monitor', icon: 'monitor', roles: TECH },
    { to: '/health', label: 'System health', icon: 'pulse', roles: TECH, dot: 'health' }] },
];
// A small red dot, with words for screen readers: something in System health is not working.
const RedDot = () => <span className="health-dot" role="img" aria-label="Something is not working" title="Something is not working" />;

function PrefSwitches({ menu }) {
  const { lang, setLang, eth, setEth } = usePrefs();
  const items = [
    ['globe', lang === 'en' ? 'አማርኛ' : 'English', () => setLang(lang === 'en' ? 'am' : 'en')],
    ['calendar', eth ? 'International date and time' : 'Ethiopian date and time', () => setEth(!eth)],
  ];
  return items.map(([icon, label, fn]) => <button key={icon} className="link" onClick={fn}>{menu && <Icon name={icon} />}{label}</button>);
}

function ThemeToggle() {
  const { isDark, toggleTheme } = usePrefs();
  return <button className="icon" onClick={toggleTheme} aria-label={isDark ? 'Switch to light screen' : 'Switch to dark screen'}><Icon name={isDark ? 'sun' : 'moon'} /></button>;
}

function Login({ onDone }) {
  const { t } = usePrefs();
  const [f, setF] = useState({ username: '', password: '' });
  const act = useAction();
  const submit = e => { e.preventDefault(); act.run(async () => { await api('/auth/login', { method: 'POST', body: f }); store.set('signedIn', '1'); onDone(); }); };
  return (
    <main className="login">
      <div className="pitch">
        <Brand />
        <h1>Your working day, <em>recorded for you.</em></h1>
        <div className="points">
          <span><Icon name="finger" />Touch the reader when you arrive and when you leave</span>
          <span><Icon name="plane" />Ask for leave and see your balance at any time</span>
          <span><Icon name="bell" />Hear back from your supervisor the moment they decide</span>
        </div>
      </div>
      <form onSubmit={submit}>
        <div><h2>{t('Log in')}</h2><p className="hint">Welcome back. Use the employee ID HR gave you.</p></div>
        <Field label={t('Employee ID or email')}><input autoFocus autoComplete="username" value={f.username} onChange={e => setF({ ...f, username: e.target.value })} required /></Field>
        <Field label={t('Password')}><PasswordInput autoComplete="current-password" value={f.password} onChange={e => setF({ ...f, password: e.target.value })} required /></Field>
        <ErrorNote>{act.error}</ErrorNote>
        <button className="primary" disabled={act.busy}>{act.busy ? 'Logging in…' : t('Log in')}</button>
        <small style={{ textAlign: 'center' }}>{t('Forgot your password? Ask IT to reset it.')}</small>
        <div className="switches"><PrefSwitches /></div>
        <ThemePicker />
      </form>
    </main>
  );
}

export function ChangePassword({ forced, onDone }) {
  const { t } = usePrefs();
  const [f, setF] = useState({ current: '', next: '', again: '' });
  const act = useAction();
  const submit = e => {
    e.preventDefault();
    if (f.next !== f.again) return act.setError('The two new passwords do not match');
    act.run(async () => { await api('/auth/change-password', { method: 'POST', body: f }); onDone(); });
  };
  const strength = f.next.length >= 12 ? 3 : f.next.length >= 8 ? 2 : f.next ? 1 : 0;
  return (
    <form onSubmit={submit} className="form">
      {forced && <><Brand /><div><h2>Choose your own password</h2><p className="hint">You logged in with a temporary password. Pick one only you know, with at least 8 characters.</p></div></>}
      <Field label={forced ? 'Temporary password' : 'Current password'}><PasswordInput autoComplete="current-password" value={f.current} onChange={e => setF({ ...f, current: e.target.value })} required /></Field>
      <Field label="New password"><PasswordInput autoComplete="new-password" minLength={8} value={f.next} onChange={e => setF({ ...f, next: e.target.value })} required />
        {strength > 0 && <div className="meter" style={{ maxWidth: 'none', marginTop: '.4rem' }}><i className={strength === 1 ? 'bad' : strength === 2 ? 'warn' : ''} style={{ width: `${strength * 33.4}%` }} /></div>}
        <small>{['', 'Too short', 'Good', 'Strong'][strength]}</small></Field>
      <Field label="New password again"><PasswordInput autoComplete="new-password" value={f.again} onChange={e => setF({ ...f, again: e.target.value })} required /></Field>
      <ErrorNote>{act.error}</ErrorNote>
      <button className="primary" disabled={act.busy}>{t('Save')} password</button>
    </form>
  );
}

export default function App() {
  const { t } = usePrefs();
  const [user, setUser] = useState(null);
  const [ready, setReady] = useState(false);
  const [menu, setMenu] = useState(false);
  const [meOpen, setMeOpen] = useState(false);
  const [password, setPassword] = useState(false);
  const [counts, setCounts] = useState({});
  const location = useLocation();
  // Someone who was logged in and whose connection fails is not sent to the login screen: the app waits and
  // tries again (2, 4, 8 … 60 s), because their session is most likely still valid.
  const [away, setAway] = useState(false);
  const load = (wait = 2000) => api('/me').then(u => { store.set('signedIn', '1'); setAway(false); setUser(u); setReady(true); })
    .catch(e => {
      if (e.network && store.get('signedIn')) { setAway(true); setTimeout(() => load(Math.min(wait * 2, 60000)), wait); return; }
      setUser(null); setReady(true);
    });
  useEffect(() => { load(); }, []);
  const loadCounts = () => api('/counts').then(setCounts).catch(() => {});
  useEffect(() => { if (user && !user.must_change_password) loadCounts(); setMenu(false); setMeOpen(false); }, [user, location.pathname]);
  // New notifications arrive while the app is open (reminders run every 10 minutes), so check now and then.
  useEffect(() => { if (!user || user.must_change_password) return; const id = setInterval(loadCounts, 120000); return () => clearInterval(id); }, [user]);
  if (!ready) return <Waiting>{away ? 'Cannot reach the attendance system yet. Check the internet connection; trying again…' : 'Loading…'}</Waiting>;
  if (!user) return <Login onDone={load} />;
  if (user.must_change_password) return <main className="login single"><ChangePassword forced onDone={load} /></main>;

  // A login that is not a person at work (the built-in administrator) has nothing personal to show.
  const tracked = user.track_attendance !== false;
  const groups = NAV.map(g => ({ ...g, items: g.items.filter(n => (!n.roles || n.roles.includes(user.role)) && !n.notRoles?.includes(user.role) && (!n.personal || tracked)) })).filter(g => g.items.length);
  const can = path => groups.some(g => g.items.some(n => n.to === path));
  const logout = () => { store.set('signedIn', null); api('/auth/logout', { method: 'POST' }).catch(() => {}).finally(() => setUser(null)); };
  const waiting = (counts.notifications || 0) + (counts.approvals || 0);
  return (
    <div className="shell">
      <header className="topbar">
        <Brand />
        <span className="top-actions"><ThemeToggle /><span className="menu-wrap"><button className="icon" onClick={() => setMenu(true)} aria-label="Menu"><Icon name="menu" /></button>
        {waiting > 0 && <span className="count">{waiting}</span>}{can('/health') && counts.health > 0 && <RedDot />}</span></span>
      </header>
      {menu && <div className="scrim" onClick={() => setMenu(false)} />}
      <aside className={menu ? 'open' : ''}>
        <Brand />
        <nav className="side-nav">
          {groups.map(g => (
            <section key={g.group}>
              {groups.length > 1 && <h3>{g.group}</h3>}
              {g.items.map(n => <NavLink key={n.to} to={n.to} end={n.to === '/'}><Icon name={n.icon} />{t(n.label)}{counts[n.count] > 0 && <span className="count">{counts[n.count]}</span>}{n.dot && counts[n.dot] > 0 && <RedDot />}</NavLink>)}
            </section>
          ))}
        </nav>
        <SidebarClock />
        <div className="me">
          {meOpen && <div className="me-menu">
            <p className="menu-label">Screen</p>
            <ThemePicker />
            <hr />
            <PrefSwitches menu />
            <hr />
            <button className="link" onClick={() => { setPassword(true); setMeOpen(false); }}><Icon name="key" />{t('Change password')}</button>
            <button className="link" onClick={logout}><Icon name="logout" />{t('Log out')}</button>
          </div>}
          <button onClick={() => setMeOpen(!meOpen)} aria-expanded={meOpen}>
            <Avatar name={user.full_name} /><span className="who"><strong>{user.full_name}</strong><small>{tracked ? t(ROLE_LABEL[user.role] || user.role) : 'System account'}</small></span><span className="chev" aria-hidden="true">⋯</span>
          </button>
        </div>
      </aside>
      <main>
        <ConnectionBanner />
        <PageGuard at={location.pathname}><Suspense fallback={<PageSkeleton />}>
        <Routes>
          <Route path="/" element={TEAM.includes(user.role) ? <Dashboard user={user} /> : tracked ? <Home user={user} onRead={loadCounts} /> : <Navigate to="/notifications" replace />} />
          {tracked && <Route path="/me" element={<Home user={user} onRead={loadCounts} />} />}
          <Route path="/notifications" element={<Notifications onRead={loadCounts} />} />
          {tracked && <Route path="/attendance" element={<MyAttendance />} />}
          {tracked && <Route path="/leave" element={<MyLeave />} />}
          {can('/team') && <Route path="/team" element={<TeamToday user={user} />} />}
          {can('/team') && <Route path="/people/:id" element={<Person />} />}
          {can('/approvals') && <Route path="/approvals" element={<Approvals user={user} onDone={loadCounts} />} />}
          {can('/exceptions') && <Route path="/exceptions" element={<Exceptions user={user} />} />}
          {can('/employees') && <Route path="/employees" element={<Employees user={user} />} />}
          {can('/leave-calendar') && <Route path="/leave-calendar" element={<LeaveCalendar />} />}
          {can('/reports') && <Route path="/reports" element={<Reports user={user} />} />}
          {can('/settings') && <Route path="/settings" element={<Settings user={user} />} />}
          {can('/health') && <Route path="/health" element={<SystemHealth />} />}
          {can('/users') && <Route path="/users" element={<UserManagement />} />}
          {can('/monitor') && <Route path="/monitor" element={<Monitor />} />}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </Suspense></PageGuard>
      </main>
      {password && <Modal title={t('Change password')} onClose={() => setPassword(false)}><ChangePassword onDone={() => setPassword(false)} /></Modal>}
    </div>
  );
}
