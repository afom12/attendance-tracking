// Closed months (FR-64). Kept apart from the rest so the attendance engine can ask "is this day closed?"
// without loading anything else. The list is small and changes rarely, so it is remembered between questions.
import { q } from './db.js';

let closed = null;
export async function closedMonths() {
  if (!closed) closed = new Set((await q("SELECT month FROM months WHERE status = 'closed'")).map(r => r.month));
  return closed;
}
export const forgetClosedMonths = () => { closed = null; };
export const isClosed = async date => (await closedMonths()).has(String(date).slice(0, 7));
const NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthName = m => `${NAMES[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}`;
export const nextMonth = m => { const [y, mo] = m.split('-').map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`; };
// Refuse a change that touches a closed month. Give one date, or the first and last day of a range.
export async function assertOpen(from, to = from) {
  const months = await closedMonths();
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = nextMonth(m)) {
    if (!months.has(m)) continue;
    const e = new Error(`${monthName(m)} is closed for payroll, so nothing in it can change. An administrator can reopen the month (Month close).`);
    e.status = 409; throw e;
  }
}
