// Who decides whose requests. One rule, used for leave and for attendance corrections,
// so the answer shown to the employee is always the one the server enforces.
//
//   1. The supervisor of the person's department decides.
//   2. If that supervisor is away on approved leave today, HR can decide as well.
//   3. Nobody decides for themselves. A supervisor's own requests, and those of people in a
//      department without a supervisor, go to HR.
//   4. Requests from HR officers and administrators go to management and to the other HR people.
//   5. An approver who has handed over to a stand-in for today is joined by that person (delegation).
//      Both can decide, so nothing waits if the approver comes back early.
//   6. An IT admin is never an approver: not as a supervisor, not as a stand-in. A department whose
//      supervisor is an IT admin counts as having no supervisor, so its requests go to HR.
//   7. If that leaves nobody, management decides. If there is still nobody, the request is refused
//      when it is sent, with the reason, instead of waiting for ever.
import { q, q1 } from './db.js';
import { today, isHr } from './util.js';

export async function approversOf(empId) {
  const e = await q1(`SELECT e.id, e.role, d.supervisor_id FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = $1`, [empId]);
  if (!e) return { list: [], via: 'none' };
  const people = (roles) => q(`SELECT id, full_name, role FROM employees WHERE active AND role = ANY($1) AND id <> $2 ORDER BY full_name`, [roles, e.id]);
  const sup = e.supervisor_id && e.supervisor_id !== e.id
    ? await q1(`SELECT s.id, s.full_name, s.role, EXISTS (SELECT 1 FROM leave_requests r WHERE r.employee_id = s.id AND r.status = 'approved'
          AND r.start_date <= $2 AND r.end_date >= $2) AS away FROM employees s WHERE s.id = $1 AND s.active AND s.role <> 'it_admin'`, [e.supervisor_id, today()])
    : null;
  const hr = await people(['hr', 'admin']), management = await people(['management']);
  const senior = ['hr', 'admin', 'management'].includes(e.role);
  let list, via;
  if (sup && !sup.away) { list = [sup]; via = 'supervisor'; }
  else if (sup) { list = [sup, ...hr.filter(x => x.id !== sup.id)]; via = 'supervisor_away'; }
  else if (senior) { list = [...management, ...hr]; via = 'senior'; }
  else { list = hr; via = 'hr'; }
  if (!list.length) { list = management; via = 'management'; }
  list = list.map(({ id, full_name }) => ({ id, full_name }));
  if (list.length) {
    const standIns = await q(`SELECT t.id, t.full_name, f.full_name AS for_name FROM delegations g JOIN employees t ON t.id = g.to_id AND t.active AND t.role <> 'it_admin'
      JOIN employees f ON f.id = g.from_id WHERE g.cancelled_at IS NULL AND g.start_date <= $1 AND g.end_date >= $1 AND g.from_id = ANY($2) ORDER BY g.id`,
      [today(), list.map(x => x.id)]);
    for (const x of standIns) if (x.id !== e.id && !list.some(y => y.id === x.id)) list.push({ id: x.id, full_name: x.full_name, standing_in_for: x.for_name });
  }
  return { list, via: list.length ? via : 'none' };
}

// May this user decide a request from this employee? HR always can, except for their own. IT admin never can.
export async function canDecide(user, empId) {
  if (user.id === +empId || user.role === 'it_admin') return false;
  if (isHr(user)) return true;
  return (await approversOf(empId)).list.some(a => a.id === user.id);
}

export const NO_APPROVER = 'Nobody is set up to decide your requests yet. An administrator needs to choose a supervisor for your department, or add a manager or a second HR officer.';
