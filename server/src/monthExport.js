// Excel and PDF files for the monthly activity report. They are built from the same data as the screen
// (monthReport.js), so a file never says something the screen does not.
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { local } from './util.js';
import { DAY_LABEL, FLAG_LABEL, BREAK_LABEL, ATTENTION, DATE_KINDS } from './monthReport.js';

export const COMPANY = 'Trade Ethiopia';
const madeOn = () => { const d = new Date(Date.now() + 3 * 36e5).toISOString(); return `${d.slice(0, 10)} ${d.slice(11, 16)} (Ethiopian time)`; };
const clock = m => m == null ? '' : `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
export const shiftText = s => !s ? '' : `${clock(s.start_min)}-${clock(s.end_min)}${s.break_start != null ? ` (break ${clock(s.break_start)}-${clock(s.break_end)})` : ''}`;
export const EXCEPTION_LABEL = { pending: 'Unresolved', under_review: 'Under review', held: 'Waiting for reader data', resolved: 'Resolved' };
const KIND_LABEL = { late: 'Late', absent: 'Absent', leave: 'On leave', missing: 'Missing punches', incomplete: 'Incomplete', corrected: 'Corrected by HR', breaks: 'Break problems', waiting: 'Waiting for reader data' };

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const monthTitle = m => `${MONTHS[+m.slice(5, 7) - 1]} ${m.slice(0, 4)}`;
const hm = ts => { if (!ts) return ''; const m = local(ts).min; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
export const dur = min => !min ? '' : min < 60 ? `${min}m` : `${Math.floor(min / 60)}h${min % 60 ? ` ${min % 60}m` : ''}`;
const dayLabel = d => `${WD[d.weekday]} ${+d.date.slice(8)} ${MONTHS[+d.date.slice(5, 7) - 1].slice(0, 3)}`;

export function statusText(d) {
  if (d.status === 'holiday') return `Holiday${d.holiday ? ': ' + d.holiday : ''}`;
  if (d.status === 'leave') return `On leave${d.leave_type ? ` (${d.leave_type})` : ''}`;
  return DAY_LABEL[d.status] || d.status;
}
export function notesText(d) {
  const n = [];
  if (d.flag) n.push(FLAG_LABEL[d.flag] || d.flag);
  if (d.leave_part > 0 && d.status !== 'leave') n.push(`Half day of leave${d.leave_type ? ` (${d.leave_type})` : ''}`);
  if (d.excused_min > 0) n.push(`${d.excused_min} min with permission`);
  if (d.break_state && d.break_state !== 'ok') n.push(BREAK_LABEL[d.break_state] + (d.break_state === 'long' ? ` (+${d.long_break_min} min)` : ''));
  if (d.break_count > 1) n.push(`${d.break_count} breaks`);
  if (d.early_min > 0) n.push(`Left ${d.early_min} min early`);
  if (d.overtime_min > 0) n.push(`Overtime ${d.overtime_min} min${d.overtime_status === 'pending' ? ', waiting for approval' : d.overtime_status === 'rejected' ? ', not approved' : ''}`);
  if (d.manual) n.push('Corrected by HR' + (d.note ? `: ${d.note}` : ''));
  if (d.correction_waiting) n.push('Correction request waiting');
  if (d.worked_out) n.push('Worked out now (not yet recorded by the system)');
  return n.join('; ');
}
const attentionText = a => a.map(x => x.text).join(', ');

// ---------- Excel ----------
const SUMMARY_COLS = [
  ['Employee ID', e => e.employee.employee_no, 13], ['Name', e => e.employee.full_name, 26], ['Position', e => e.employee.job_title || '', 18],
  ['Department', e => e.employee.department || '', 18], ['Working days', e => e.totals.scheduled_days, 9], ['Present', e => e.totals.present_days, 9],
  ['Late days', e => e.totals.late_days, 9], ['Late minutes', e => e.totals.late_min, 10], ['Absent days', e => e.totals.absent_days, 9],
  ['Waiting for reader data', e => e.totals.waiting_days, 11], ['Leave days', e => e.totals.leave_days, 9], ['Extra days', e => e.totals.extra_days, 9], ['No check-in', e => e.totals.missing_in, 10],
  ['No check-out', e => e.totals.missing_out, 10], ['Corrected by HR', e => e.totals.corrected_days, 11], ['Hours worked', e => Math.round(e.totals.worked_min / 6) / 10, 10],
  ['Early-leave minutes', e => e.totals.early_min, 12], ['Breaks', e => e.totals.breaks_total, 8], ['Break time (min)', e => e.totals.break_min, 11],
  ['Average break (min)', e => e.totals.avg_break_min, 11], ['Long breaks', e => e.totals.long_breaks, 9], ['Minutes over break', e => e.totals.long_break_min, 11],
  ['No return from break', e => e.totals.missing_break_in, 11], ['Needs attention', e => attentionText(e.attention), 40],
];
const DAILY_COLS = [
  ['Employee ID', 13], ['Name', 24], ['Date', 11], ['Day', 6], ['Scheduled shift', 24], ['Status', 22], ['Check-in', 9], ['Break out', 9], ['Break in', 9], ['Check-out', 9],
  ['Break (min)', 9], ['Hours worked', 10], ['Late (min)', 9], ['Exception', 13], ['Notes', 60],
];
const STATUS_COL = 6;
const FILL = { absent: 'FFFDE2E1', late: 'FFFFF1D6', half_day: 'FFFFE4B5', leave: 'FFE3EEFB', holiday: 'FFEDEDED', off: 'FFF5F5F5' };

export async function monthWorkbook(report, filters) {
  const wb = new ExcelJS.Workbook();
  wb.created = new Date(); wb.creator = COMPANY; wb.title = `${COMPANY}: monthly attendance activity, ${monthTitle(report.month)}`;
  const sum = wb.addWorksheet('Summary', { views: [{ state: 'frozen', ySplit: 1, xSplit: 2 }] });
  sum.columns = SUMMARY_COLS.map(([header, , width]) => ({ header, width }));
  for (const p of report.people) sum.addRow(SUMMARY_COLS.map(([, f]) => f(p)));
  // Totals of the selection, from the same figures as the rows above (shown on the screen too).
  if (report.people.length > 1) {
    const total = sum.addRow(SUMMARY_COLS.map(([h, f], i) => i === 1 ? 'Total' : i < 4 || h === 'Needs attention' ? ''
      : Math.round(report.people.reduce((n, p) => n + (+f(p) || 0), 0) * 10) / 10));
    total.font = { bold: true }; total.border = { top: { style: 'thin' } };
  }
  sum.getRow(1).font = { bold: true }; sum.getRow(1).alignment = { wrapText: true, vertical: 'top' };
  if (report.people.length) sum.autoFilter = { from: 'A1', to: { row: 1, column: SUMMARY_COLS.length } };

  const daily = wb.addWorksheet('Daily', { views: [{ state: 'frozen', ySplit: 1 }] });
  daily.columns = DAILY_COLS.map(([header, width]) => ({ header, width }));
  daily.getRow(1).font = { bold: true };
  for (const p of report.people) for (const d of p.days) {
    const row = daily.addRow([p.employee.employee_no, p.employee.full_name, d.date, WD[d.weekday], shiftText(d.shift), statusText(d), hm(d.check_in), hm(d.break_out),
      hm(d.break_in), hm(d.check_out), d.break_min || '', d.worked_min ? Math.round(d.worked_min / 6) / 10 : '', d.late_min || '',
      EXCEPTION_LABEL[d.exception_status] || '', notesText(d)]);
    if (FILL[d.status]) row.getCell(STATUS_COL).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: FILL[d.status] } };
  }
  if (report.people.length) daily.autoFilter = { from: 'A1', to: { row: 1, column: DAILY_COLS.length } };

  // A filtered export (late, absent, missing punches...) also lists just the matching dates.
  const kind = DATE_KINDS[report.status] ? report.status : null;
  if (kind) {
    const only = wb.addWorksheet(`${KIND_LABEL[kind]} dates`.slice(0, 31), { views: [{ state: 'frozen', ySplit: 1 }] });
    only.columns = DAILY_COLS.map(([header, width]) => ({ header, width }));
    only.getRow(1).font = { bold: true };
    for (const p of report.people) for (const d of p.days.filter(DATE_KINDS[kind])) only.addRow([p.employee.employee_no, p.employee.full_name, d.date, WD[d.weekday],
      shiftText(d.shift), statusText(d), hm(d.check_in), hm(d.break_out), hm(d.break_in), hm(d.check_out), d.break_min || '',
      d.worked_min ? Math.round(d.worked_min / 6) / 10 : '', d.late_min || '', EXCEPTION_LABEL[d.exception_status] || '', notesText(d)]);
  }

  const notes = wb.addWorksheet('About this report');
  notes.getColumn(1).width = 110;
  [`${COMPANY}`, `Monthly attendance activity: ${monthTitle(report.month)} (${report.from} to ${report.to}; figures up to ${report.until}).`,
   `Selection: ${filters}.`,
   'Times are Ethiopian local time (Africa/Addis_Ababa).',
   'Working days follow each person\'s schedule; days off, public holidays and approved leave are never counted as absences.',
   'Late is counted after the grace time set in Settings. "Late (half day)" means arriving too late for a full day.',
   'Breaks are worked out from the punches between arrival and departure. A break with no return punch is listed but not counted as time away.',
   `Needs attention: late ${ATTENTION.late_days} or more times, absent ${ATTENTION.absent_days} or more days, incomplete days, days to review, waiting corrections or overtime, long breaks.`,
   'This report gives attendance facts for HR to review. It does not calculate pay or deductions.',
   `Generated on ${madeOn()}.`].forEach(t => notes.addRow([t]));
  return wb;
}

// ---------- PDF ----------
// The built-in PDF fonts cover Latin letters only; anything else is shown as "?" rather than breaking the file.
const latin = s => String(s ?? '').replace(/[^\x20-\xFF]/g, '?');
const INK = '#1f2733', SOFT = '#6b7380', LINE = '#d9dde3', BRAND = '#1d3a5f';
const TONE = { absent: '#b42318', late: '#9a6700', half_day: '#9a6700', leave: '#1d4ed8', holiday: SOFT, off: SOFT, upcoming: SOFT, not_employed: SOFT };

function newDoc() {
  return new PDFDocument({ size: 'A4', layout: 'landscape', margins: { top: 36, bottom: 40, left: 36, right: 36 }, bufferPages: true,
    info: { Title: `${COMPANY}: monthly attendance activity`, Creator: `${COMPANY} attendance system` } });
}
// The footer sits in the bottom margin. pdfkit starts a new page for any text written below the margin, so
// the margin is lifted while the footer is written (otherwise every footer adds a blank page).
function footer(doc) {
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const bottom = doc.page.margins.bottom, y = doc.page.height - 28;
    doc.page.margins.bottom = 0;
    doc.font('Helvetica').fontSize(7.5).fillColor(SOFT)
      .text(`${COMPANY} · Generated ${madeOn()}. Times are Ethiopian local time. Attendance facts for HR review; no pay calculations.`, 36, y, { lineBreak: false })
      .text(`Page ${i - range.start + 1} of ${range.count}`, doc.page.width - 136, y, { width: 100, align: 'right', lineBreak: false });
    doc.page.margins.bottom = bottom;
  }
}
// A simple table that continues on new pages and repeats its header.
function table(doc, cols, rows, { rowTone } = {}) {
  const x0 = doc.page.margins.left, width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const total = cols.reduce((n, c) => n + c.w, 0), scale = width / total;
  const limit = () => doc.page.height - doc.page.margins.bottom - 10;
  // Headings may wrap onto two lines ("No check-out"): the heading band is as tall as its tallest label,
  // so the first row always starts below it.
  doc.font('Helvetica-Bold').fontSize(7.5);
  const headH = Math.max(16, ...cols.map(c => doc.heightOfString(c.label, { width: c.w * scale - 6 }) + 9));
  const header = () => {
    let x = x0; const y = doc.y;
    doc.rect(x0, y, width, headH).fill('#eef1f5');
    doc.font('Helvetica-Bold').fontSize(7.5).fillColor(INK);
    for (const c of cols) { doc.text(c.label, x + 3, y + 4.5, { width: c.w * scale - 6, align: c.align || 'left' }); x += c.w * scale; }
    doc.x = x0; doc.y = y + headH;
  };
  if (doc.y + headH + 14 > limit()) doc.addPage();   // never leave a heading alone at the foot of a page
  header();
  for (const r of rows) {
    doc.font('Helvetica').fontSize(7.5);
    const h = Math.max(14, ...cols.map((c, i) => doc.heightOfString(latin(r[i]), { width: c.w * scale - 6 }) + 6));
    if (doc.y + h > limit()) { doc.addPage(); header(); }
    // Set after a possible page break: the heading above is bold, the rows are not.
    doc.font('Helvetica').fontSize(7.5);
    const y = doc.y; let x = x0;
    cols.forEach((c, i) => {
      doc.fillColor(i === (rowTone?.col ?? -1) && rowTone.color(r) ? rowTone.color(r) : INK);
      doc.text(latin(r[i]), x + 3, y + 3.5, { width: c.w * scale - 6, align: c.align || 'left' });
      x += c.w * scale;
    });
    doc.moveTo(x0, y + h).lineTo(x0 + width, y + h).lineWidth(0.5).strokeColor(LINE).stroke();
    doc.x = x0; doc.y = y + h;
  }
}
// Statistic boxes, 8 to a row. The top of the block is read once: every text() call moves doc.y, so
// reading it inside the loop made each box start lower than the one before.
function stats(doc, items) {
  const x0 = doc.page.margins.left, width = doc.page.width - x0 * 2, per = 8, w = width / per, top = doc.y;
  items.forEach(([label, value], i) => {
    const col = i % per, row = Math.floor(i / per), x = x0 + col * w, y = top + row * 36;
    doc.roundedRect(x + 2, y, w - 4, 32, 4).lineWidth(0.6).strokeColor(LINE).stroke();
    doc.font('Helvetica-Bold').fontSize(12).fillColor(INK).text(latin(value), x + 8, y + 4, { width: w - 16, lineBreak: false });
    doc.font('Helvetica').fontSize(7).fillColor(SOFT).text(label, x + 8, y + 20, { width: w - 16, lineBreak: false });
  });
  doc.x = x0; doc.y = top + Math.ceil(items.length / per) * 36 + 6;
}

export function personPdf(p, report) {
  const doc = newDoc(), e = p.employee, t = p.totals;
  doc.font('Helvetica-Bold').fontSize(9).fillColor(SOFT).text(COMPANY.toUpperCase(), { characterSpacing: 1 });
  doc.font('Helvetica-Bold').fontSize(16).fillColor(BRAND).text('Monthly attendance activity');
  doc.font('Helvetica').fontSize(10).fillColor(INK)
    .text(latin(`${e.full_name}  ·  ${e.employee_no}${e.job_title ? '  ·  ' + e.job_title : ''}  ·  ${e.department || 'No department'}`))
    .fillColor(SOFT).text(`${monthTitle(report.month)} (${report.from} to ${report.to})${report.until < report.to ? `, figures up to ${report.until}` : ''}`);
  doc.moveDown(0.6);
  stats(doc, [
    ['Working days', t.scheduled_days], ['Present', t.present_days], ['Late', `${t.late_days}`], ['Late time', dur(t.late_min) || '0'],
    ['Absent', t.absent_days], ['On leave', t.leave_days], ['No check-in', t.missing_in], ['No check-out', t.missing_out],
    ['Hours worked', dur(t.worked_min) || '0'], ['Corrected by HR', t.corrected_days], ['Breaks', t.breaks_total], ['Break time', dur(t.break_min) || '0'],
    ['Average break', dur(t.avg_break_min) || '-'], ['Long breaks', t.long_breaks], ['No return from break', t.missing_break_in], ['Extra days', t.extra_days],
    // Days whose reader data has not arrived yet: not absences, and not settled either.
    ...(t.waiting_days ? [['Waiting for reader data', t.waiting_days]] : []),
  ]);
  if (p.attention.length) doc.font('Helvetica-Bold').fontSize(9).fillColor('#9a6700').text(latin('Needs attention: ' + attentionText(p.attention))).moveDown(0.4);
  table(doc, [
    { label: 'Date', w: 9 }, { label: 'Shift', w: 9 }, { label: 'Status', w: 13 }, { label: 'Check-in', w: 6, align: 'center' }, { label: 'Break out', w: 6, align: 'center' },
    { label: 'Break in', w: 6, align: 'center' }, { label: 'Check-out', w: 6, align: 'center' }, { label: 'Break', w: 6, align: 'right' },
    { label: 'Worked', w: 6, align: 'right' }, { label: 'Late', w: 5, align: 'right' }, { label: 'Exception', w: 7 }, { label: 'Notes', w: 27 },
  ], p.days.map(d => [dayLabel(d), d.shift ? `${clock(d.shift.start_min)}-${clock(d.shift.end_min)}` : '', statusText(d), hm(d.check_in), hm(d.break_out), hm(d.break_in), hm(d.check_out),
    dur(d.break_min), dur(d.worked_min), d.late_min ? d.late_min + 'm' : '', EXCEPTION_LABEL[d.exception_status] || '', notesText(d), d.status]),
  { rowTone: { col: 2, color: r => TONE[r[12]] } });
  footer(doc);
  return doc;
}

export function summaryPdf(report, filters) {
  const doc = newDoc(), P = report.people, sum = k => Math.round(P.reduce((n, p) => n + p.totals[k], 0) * 10) / 10;
  doc.font('Helvetica-Bold').fontSize(9).fillColor(SOFT).text(COMPANY.toUpperCase(), { characterSpacing: 1 });
  doc.font('Helvetica-Bold').fontSize(16).fillColor(BRAND).text(`Monthly attendance activity: ${monthTitle(report.month)}`);
  doc.font('Helvetica').fontSize(9).fillColor(SOFT).text(latin(`${filters}. ${P.length} ${P.length === 1 ? 'person' : 'people'}.${report.until < report.to ? ` Figures up to ${report.until}.` : ''}`));
  doc.moveDown(0.6);
  // Payroll preparation summary for the selection.
  stats(doc, [['Employees', P.length], ['Present days', sum('present_days')], ['Late occurrences', sum('late_days')], ['Absent days', sum('absent_days')],
    ['Approved leave days', sum('leave_days')], ['Missing punches', sum('missing_in') + sum('missing_out')], ['Hours worked', dur(sum('worked_min')) || '0'],
    ...(sum('waiting_days') ? [['Waiting for reader data', sum('waiting_days')]] : []), ['Need review', P.filter(p => p.attention.length).length]]);
  const kind = DATE_KINDS[report.status] ? report.status : null;
  table(doc, [
    { label: 'Name', w: 20 }, { label: 'ID', w: 8 }, { label: 'Department', w: 12 }, { label: 'Working days', w: 6, align: 'right' },
    { label: 'Present', w: 6, align: 'right' }, { label: 'Late', w: 5, align: 'right' }, { label: 'Late time', w: 7, align: 'right' },
    { label: 'Absent', w: 6, align: 'right' }, { label: 'Leave', w: 5, align: 'right' }, { label: 'No check-in', w: 6, align: 'right' },
    { label: 'No check-out', w: 6, align: 'right' }, { label: 'Hours', w: 7, align: 'right' }, { label: 'Break time', w: 7, align: 'right' },
    { label: kind ? `${KIND_LABEL[kind]} dates` : 'Needs attention', w: 22 },
  ], P.map(p => [p.employee.full_name, p.employee.employee_no, p.employee.department || '', p.totals.scheduled_days, p.totals.present_days,
    p.totals.late_days, dur(p.totals.late_min), p.totals.absent_days, p.totals.leave_days, p.totals.missing_in, p.totals.missing_out,
    dur(p.totals.worked_min), dur(p.totals.break_min), kind ? p.dates[kind].map(d => +d.slice(8)).join(', ') : attentionText(p.attention)]));
  footer(doc);
  return doc;
}
