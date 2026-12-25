import type { EmployeeRole, EmploymentType } from './leaveTypes.ts';

export interface ParsedEmployeeImportRow {
  id: string;
  fullName: string;
  position: string;
  department: string;
  role: EmployeeRole;
  employmentType?: EmploymentType;
  email?: string;
  lineUserId?: string;
  annualQuotaHours?: number;
  personalQuotaHours?: number;
  sickQuotaHours?: number;
  approverId?: string;
}

const HEADER_FIRST_CELLS = new Set([
  'id',
  'emp_id',
  'employee_id',
  'employeeid',
  'รหัสพนักงาน',
  'รหัส',
]);

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function normalizeRole(raw: string): EmployeeRole {
  const v = raw.trim().toLowerCase();
  if (v === 'approver' || v.includes('หัวหน้า') || v.includes('อนุมัติ')) return 'approver';
  if (v === 'hr' || v.includes('บุคคล')) return 'hr';
  if (v === 'admin' || v.includes('ดูแล')) return 'admin';
  return 'employee';
}

function normalizeEmploymentType(raw: string): EmploymentType | null {
  const v = raw.trim().toLowerCase();
  if (v === 'daily' || v === 'd' || v.includes('รายวัน') || v === 'day') return 'daily';
  if (v === 'monthly' || v === 'm' || v.includes('รายเดือน') || v === 'month') return 'monthly';
  return null;
}

export function parseEmployeeCsvText(rawText: string): {
  rows: ParsedEmployeeImportRow[];
  skippedHeader: boolean;
} {
  const cleanText = rawText.replace(/^\uFEFF/, '');
  const lines = cleanText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const rows: ParsedEmployeeImportRow[] = [];
  let skippedHeader = false;

  lines.forEach((line, index) => {
    const cols = splitCsvLine(line);
    const first = (cols[0] || '').toLowerCase();
    if (index === 0 && HEADER_FIRST_CELLS.has(first)) {
      skippedHeader = true;
      return;
    }

    const id = (cols[0] || '').trim().toUpperCase();
    const fullName = (cols[1] || '').trim();
    if (!id || !fullName) return;

    const position = (cols[2] || 'Staff').trim();
    const department = (cols[3] || 'Operations').trim();
    const role = normalizeRole(cols[4] || 'employee');
    const col5 = (cols[5] || '').trim();
    const col6 = (cols[6] || '').trim();

    // Support new 9-col template (id,fullName,position,department,role,employmentType,annual,personal,sick),
    // legacy 8-col template (id,fullName,position,department,role,annual,personal,sick),
    // and older 9/10-col templates with email or LINE_User_ID.
    let employmentType: EmploymentType = 'monthly';
    let email = '';
    const lineUserId = '';
    let annualRaw = cols[5];
    let personalRaw = cols[6];
    let sickRaw = cols[7];
    let approverId = '';

    const col5EmpType = normalizeEmploymentType(col5);
    const col5IsNum = col5 !== '' && !Number.isNaN(Number(col5));
    const col6IsNum = col6 !== '' && !Number.isNaN(Number(col6));

    if (col5EmpType) {
      employmentType = col5EmpType;
      annualRaw = cols[6];
      personalRaw = cols[7];
      sickRaw = cols[8];
      approverId = (cols[9] || '').trim().toUpperCase();
    } else if (!col5IsNum && col5 !== '') {
      if (col5.includes('@')) email = col5;
      if (col6IsNum || col6 === '') {
        annualRaw = cols[6];
        personalRaw = cols[7];
        sickRaw = cols[8];
      } else {
        annualRaw = cols[7];
        personalRaw = cols[8];
        sickRaw = cols[9];
      }
    }

    const parsedAnnual = annualRaw && !Number.isNaN(Number(annualRaw)) ? Number(annualRaw) : undefined;
    const parsedPersonal =
      personalRaw && !Number.isNaN(Number(personalRaw)) ? Number(personalRaw) : undefined;
    const parsedSick = sickRaw && !Number.isNaN(Number(sickRaw)) ? Number(sickRaw) : undefined;

    rows.push({
      id,
      fullName,
      position,
      department,
      role,
      employmentType,
      email,
      lineUserId,
      annualQuotaHours: parsedAnnual,
      personalQuotaHours: parsedPersonal,
      sickQuotaHours: parsedSick,
      approverId: approverId || undefined,
    });
  });

  return { rows, skippedHeader };
}

export function downloadEmployeeCsvTemplate() {
  const header = [
    'รหัสพนักงาน',
    'ชื่อ-นามสกุล',
    'ตำแหน่ง',
    'แผนก',
    'สิทธิ์(employee/approver/hr/admin)',
    'ประเภทพนักงาน(รายเดือน/รายวัน)',
    'โควตาพักร้อน(ชม.)',
    'โควตาลากิจ(ชม.)',
    'โควตาลาป่วย(ชม.)',
    'รหัสผู้อนุมัติ(ไม่บังคับ)',
  ].join(',');

  const sampleRows = [
    'EMP101,สมหญิง รักเรียน,Officer,FM,employee,รายเดือน,80,48,240,EMP004',
    'EMP102,มานะ ขยันยิ่ง,Supervisor,PD,approver,รายเดือน,96,48,240,',
    'EMP103,เอกชัย ทำงานดี,Operator,PKG-1,employee,รายวัน,48,24,240,EMP102',
  ];

  const csvContent = `\uFEFF${header}\n${sampleRows.join('\n')}\n`;
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'workleave_employees_template.csv';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
