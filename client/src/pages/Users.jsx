// User management (IT admin and administrator; the server refuses everyone else with 403).
// Every login account in one table, with the actions IT already had on the Employees page: change the role, set a
// new password, switch the login off or on. The server applies its usual rules (only an administrator touches an
// administrator's account or gives that role; an IT admin cannot change its own role) and writes every action to
// Change history; the buttons here only follow what the server says each row allows.
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useLoad, usePrefs, useAction, Page, Modal, ErrorNote, Field, Icon, ROLE_LABEL, fold } from '../lib.jsx';
import { SortTable, Chip, copyText } from '../ittable.jsx';

const loginState = u => (!u.active ? 'left' : u.login_disabled ? 'off' : 'on');
const LOGIN = { on: ['ok', 'On'], off: ['bad', 'Off'], left: ['off', 'Left the company'] };
const NOT_ALLOWED = 'Only an administrator can change an administrator, and nobody changes their own role or login here.';

function RoleDialog({ user, roles, onClose, onDone }) {
  const [role, setRole] = useState(user.role);
  const act = useAction();
  const save = e => { e.preventDefault(); act.run(async () => { await api(`/employees/${user.id}/role`, { method: 'POST', body: { role } }); onDone(); }); };
  return (
    <Modal title={`Change role: ${user.full_name}`} onClose={onClose}>
      <form className="form" onSubmit={save}>
        <Field label="Role"><select value={role} onChange={e => setRole(e.target.value)} autoFocus>
          {roles.map(r => <option key={r} value={r}>{ROLE_LABEL[r] || r}</option>)}</select></Field>
        <p className="hint">The new role applies at the person's next click. It is written to Change history.</p>
        <ErrorNote>{act.error}</ErrorNote>
        <div className="inline"><button className="primary" disabled={act.busy || role === user.role}>Save role</button><button type="button" className="quiet" onClick={onClose}>Cancel</button></div>
      </form>
    </Modal>
  );
}

function ResetDialog({ user, onClose, onDone }) {
  const act = useAction();
  const [temp, setTemp] = useState(null);
  const [copied, setCopied] = useState('');
  const reset = () => act.run(async () => { setTemp((await api(`/employees/${user.id}/reset-password`, { method: 'POST', body: {} })).temp_password); onDone(); });
  return (
    <Modal title={`Reset password: ${user.full_name}`} onClose={onClose}>
      {!temp ? <div className="form">
        <p>A new starting password is made for <strong>{user.full_name}</strong>. Their old password and their open sessions stop working at once, and they choose their own password at the next login.</p>
        <ErrorNote>{act.error}</ErrorNote>
        <div className="inline"><button className="primary" onClick={reset} disabled={act.busy}>Make a new password</button><button className="quiet" onClick={onClose}>Cancel</button></div>
      </div> : <div className="form">
        <p>Give this to <strong>{user.full_name}</strong>. They log in with employee ID <strong>{user.employee_no}</strong>. It is shown only now.</p>
        <p className="temp">{temp}</p>
        <div className="it-copy"><button className="quiet" onClick={async () => setCopied(await copyText(temp) ? 'Copied.' : 'Could not copy: write it down.')}><Icon name="file" />Copy</button>
          <span role="status" className="hint">{copied}</span></div>
        <button className="primary" onClick={onClose}>I have written it down</button>
      </div>}
    </Modal>
  );
}

function LoginDialog({ user, onClose, onDone }) {
  const act = useAction();
  const turnOn = user.login_disabled;
  const go = () => act.run(async () => { await api(`/employees/${user.id}/login`, { method: 'POST', body: { enabled: turnOn } }); onDone(); onClose(); });
  return (
    <Modal title={`${turnOn ? 'Switch login on' : 'Switch login off'}: ${user.full_name}`} onClose={onClose}>
      <div className="form">
        <p>{turnOn ? `${user.full_name} can log in again with their password.`
          : `${user.full_name} cannot log in until it is switched on again, and their open sessions end at once. Their employment, attendance and leave are not affected.`}</p>
        <ErrorNote>{act.error}</ErrorNote>
        <div className="inline"><button className={turnOn ? 'primary' : 'danger'} onClick={go} disabled={act.busy}>{turnOn ? 'Switch login on' : 'Switch login off'}</button><button className="quiet" onClick={onClose}>Cancel</button></div>
      </div>
    </Modal>
  );
}

export function UserManagement() {
  const { fmtStamp, t } = usePrefs();
  const [data, reload, error] = useLoad('/users');
  const [search, setSearch] = useState('');
  const [role, setRole] = useState('');
  const [login, setLogin] = useState('');
  const [dialog, setDialog] = useState(null);   // { kind: 'role' | 'reset' | 'login', user }
  const rows = useMemo(() => (data?.users || []).filter(u => {
    if (role && u.role !== role) return false;
    if (login === 'on' && loginState(u) !== 'on') return false;
    if (login === 'off' && loginState(u) === 'on') return false;
    const s = fold(search);
    return !s || fold(`${u.full_name} ${u.employee_no} ${u.department || ''}`).includes(s);
  }), [data, search, role, login]);
  const close = () => setDialog(null);
  const columns = [
    { key: 'full_name', label: 'Name', render: u => <><strong>{u.full_name}</strong>{u.locked && <small className="warn">Locked after wrong passwords</small>}</> },
    { key: 'employee_no', label: 'Employee ID', render: u => <span className="it-mono">{u.employee_no}</span> },
    { key: 'department', label: 'Department', render: u => u.department || '—' },
    { key: 'role', label: 'Role', value: u => ROLE_LABEL[u.role] || u.role, render: u => t(ROLE_LABEL[u.role] || u.role) },
    { key: 'login', label: 'Login', value: u => loginState(u), render: u => <Chip tone={LOGIN[loginState(u)][0]}>{LOGIN[loginState(u)][1]}</Chip> },
    { key: 'last_login', label: 'Last login', value: u => (u.last_login ? new Date(u.last_login) : null), render: u => (u.last_login ? fmtStamp(u.last_login) : 'Never') },
    { key: 'must_change_password', label: 'Must change password', render: u => (u.must_change_password ? <Chip tone="warn">Yes</Chip> : 'No') },
    { key: 'actions', label: 'Actions', sort: false, render: u => (
      <div className="it-actions">
        <button className="quiet" disabled={!u.can_role || !u.active} title={u.can_role ? 'Change the role' : NOT_ALLOWED} onClick={() => setDialog({ kind: 'role', user: u })}>Change role</button>
        <button className="quiet" disabled={!u.can_reset || !u.active} title={u.can_reset ? 'Make a new starting password' : NOT_ALLOWED} onClick={() => setDialog({ kind: 'reset', user: u })}>Reset password</button>
        <button className="quiet" disabled={!u.can_login || !u.active} title={u.can_login ? '' : NOT_ALLOWED} onClick={() => setDialog({ kind: 'login', user: u })}>{u.login_disabled ? 'Switch login on' : 'Switch login off'}</button>
        <Link className="button quiet" to={`/employees?open=${u.id}`}>Open person</Link>
      </div>) },
  ];
  return (
    <Page title="User management" wide hint="Every login account. Changes are written to Change history (Settings).">
      <ErrorNote>{error}</ErrorNote>
      {!data && !error && <div className="skeleton" />}
      {data && <>
        {data.warning && <div className="it-warning" role="alert"><Chip tone="warn">Warning</Chip><span><strong>{data.warning}</strong> Only {data.resetters} account{data.resetters === 1 ? '' : 's'} (administrator or IT admin) can set a new password today.</span></div>}
        <div className="it-counts" aria-label="Accounts per role">
          {data.roles.map(r => <div className="it-count" key={r}><strong>{data.by_role[r] || 0}</strong><span>{t(ROLE_LABEL[r] || r)}</span></div>)}
        </div>
        <div className="it-filters">
          <label className="sr-only" htmlFor="um-search">Search</label>
          <input id="um-search" type="search" placeholder="Search name, employee ID or department" value={search} onChange={e => setSearch(e.target.value)} />
          <label><span className="sr-only">Role</span><select value={role} onChange={e => setRole(e.target.value)}>
            <option value="">All roles</option>{data.roles.map(r => <option key={r} value={r}>{ROLE_LABEL[r] || r}</option>)}</select></label>
          <label><span className="sr-only">Login</span><select value={login} onChange={e => setLogin(e.target.value)}>
            <option value="">Login on or off</option><option value="on">Login on</option><option value="off">Login off (or left)</option></select></label>
          <span className="hint">{rows.length} of {data.users.length}</span>
        </div>
        <SortTable columns={columns} rows={rows} caption="Login accounts" empty="No account matches." />
      </>}
      {dialog?.kind === 'role' && <RoleDialog user={dialog.user} roles={data.roles_offered} onClose={close} onDone={() => { close(); reload(); }} />}
      {dialog?.kind === 'reset' && <ResetDialog user={dialog.user} onClose={close} onDone={reload} />}
      {dialog?.kind === 'login' && <LoginDialog user={dialog.user} onClose={close} onDone={reload} />}
    </Page>
  );
}
