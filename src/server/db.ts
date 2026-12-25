import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_DEPARTMENT_CODES,
  normalizeDepartmentCodes,
  type ApprovalChain,
  type ApprovalLog,
  type ApprovalStep,
  type EmployeePublic,
  type EmployeeRole,
  type EmploymentType,
  type Holiday,
  type LeaveAttachmentMeta,
  type LeaveBalanceItem,
  type LeaveRequestRecord,
  type LeaveStatus,
  type LeaveType,
  type SyncQueueStatus,
  type WorkSettings,
} from '../shared/leaveTypes.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'workleave.db');
export const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

export function hashPin(pin: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(pin, salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPin(pin: string, storedHash: string): boolean {
  const [salt, key] = storedHash.split(':');
  if (!salt || !key) return false;
  const derived = crypto.scryptSync(pin, salt, 32);
  const keyBuf = Buffer.from(key, 'hex');
  if (derived.length !== keyBuf.length) return false;
  return crypto.timingSafeEqual(derived, keyBuf);
}

export function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS employees (
      id TEXT PRIMARY KEY,
      pin_hash TEXT NOT NULL,
      full_name TEXT NOT NULL,
      position TEXT NOT NULL,
      department TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('employee', 'approver', 'hr', 'admin')),
      employment_type TEXT NOT NULL DEFAULT 'monthly' CHECK(employment_type IN ('monthly', 'daily')),
      email TEXT NOT NULL DEFAULT '',
      line_user_id TEXT NOT NULL DEFAULT '',
      annual_quota_hours REAL NOT NULL DEFAULT 80,
      personal_quota_hours REAL NOT NULL DEFAULT 48,
      sick_quota_hours REAL NOT NULL DEFAULT 240,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS approval_chains (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      scope_type TEXT NOT NULL CHECK(scope_type IN ('default', 'department', 'position', 'employee')),
      scope_value TEXT NOT NULL,
      steps_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS work_settings (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      company_name TEXT NOT NULL DEFAULT 'WorkLeave Enterprise',
      work_start TEXT NOT NULL DEFAULT '08:00',
      work_end TEXT NOT NULL DEFAULT '17:00',
      break_start TEXT NOT NULL DEFAULT '12:00',
      break_end TEXT NOT NULL DEFAULT '13:00',
      hours_per_day REAL NOT NULL DEFAULT 8,
      working_days_json TEXT NOT NULL DEFAULT '[1,2,3,4,5]',
      default_annual_days REAL NOT NULL DEFAULT 6,
      default_personal_days REAL NOT NULL DEFAULT 7,
      default_sick_days REAL NOT NULL DEFAULT 30,
      allow_over_quota_personal INTEGER NOT NULL DEFAULT 1,
      sheets_spreadsheet_id TEXT NOT NULL DEFAULT '',
      sheets_spreadsheet_title TEXT NOT NULL DEFAULT '',
      sheets_auto_sync INTEGER NOT NULL DEFAULT 1,
      sheets_last_synced_at TEXT,
      line_enabled INTEGER NOT NULL DEFAULT 1,
      line_channel_token TEXT NOT NULL DEFAULT '',
      line_default_target_id TEXT NOT NULL DEFAULT '',
      line_webhook_url TEXT NOT NULL DEFAULT '',
      email_enabled INTEGER NOT NULL DEFAULT 0,
      email_sender_label TEXT NOT NULL DEFAULT 'WorkLeave Notification',
      department_codes_json TEXT NOT NULL DEFAULT '["EN","FG","FM","HR","IT","LAB","MD","MT","PD","PKG-1","PKG-2","QC","RM","SF","TR"]',
      saturday_half_day_enabled INTEGER NOT NULL DEFAULT 0,
      saturday_work_start TEXT NOT NULL DEFAULT '08:00',
      saturday_work_end TEXT NOT NULL DEFAULT '12:00'
    );

    CREATE TABLE IF NOT EXISTS holidays (
      id TEXT PRIMARY KEY,
      date TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS leave_requests (
      id TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL REFERENCES employees(id),
      leave_type TEXT NOT NULL CHECK(leave_type IN ('annual', 'personal', 'sick')),
      start_datetime TEXT NOT NULL,
      end_datetime TEXT NOT NULL,
      total_hours REAL NOT NULL,
      total_days REAL NOT NULL,
      reason TEXT NOT NULL,
      attachment_name TEXT,
      attachment_mime TEXT,
      attachment_data TEXT,
      status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'rejected', 'cancelled')),
      current_step INTEGER NOT NULL DEFAULT 1,
      total_steps INTEGER NOT NULL DEFAULT 1,
      chain_snapshot_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS approval_logs (
      id TEXT PRIMARY KEY,
      request_id TEXT NOT NULL REFERENCES leave_requests(id) ON DELETE CASCADE,
      step_order INTEGER NOT NULL,
      approver_id TEXT NOT NULL,
      approver_name TEXT NOT NULL,
      action TEXT NOT NULL CHECK(action IN ('submitted', 'approved', 'rejected', 'cancelled', 'edited')),
      comment TEXT NOT NULL DEFAULT '',
      acted_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS leave_attachments (
      id TEXT PRIMARY KEY,
      request_id TEXT NOT NULL REFERENCES leave_requests(id) ON DELETE CASCADE,
      file_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      data_url TEXT NOT NULL,
      uploaded_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notification_logs (
      id TEXT PRIMARY KEY,
      request_id TEXT NOT NULL,
      channel TEXT NOT NULL CHECK(channel IN ('line', 'email', 'in_app')),
      recipient_id TEXT NOT NULL,
      recipient_target TEXT NOT NULL,
      subject TEXT NOT NULL,
      message_preview TEXT NOT NULL,
      status TEXT NOT NULL,
      error_message TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sheets_sync_queue (
      id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending', 'synced', 'failed')),
      error_message TEXT,
      created_at TEXT NOT NULL,
      synced_at TEXT
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_leave_emp ON leave_requests(employee_id);
    CREATE INDEX IF NOT EXISTS idx_leave_status ON leave_requests(status);
    CREATE INDEX IF NOT EXISTS idx_emp_dept ON employees(department);
    CREATE INDEX IF NOT EXISTS idx_leave_att_req ON leave_attachments(request_id);
  `);

  // Safe migration: ensure approval_logs CHECK constraint includes 'edited'
  const logTableSqlRow = db
    .prepare(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'approval_logs'`)
    .get() as { sql?: string } | undefined;
  if (logTableSqlRow?.sql && !logTableSqlRow.sql.includes("'edited'")) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      BEGIN TRANSACTION;
      CREATE TABLE approval_logs_v2 (
        id TEXT PRIMARY KEY,
        request_id TEXT NOT NULL REFERENCES leave_requests(id) ON DELETE CASCADE,
        step_order INTEGER NOT NULL,
        approver_id TEXT NOT NULL,
        approver_name TEXT NOT NULL,
        action TEXT NOT NULL CHECK(action IN ('submitted', 'approved', 'rejected', 'cancelled', 'edited')),
        comment TEXT NOT NULL DEFAULT '',
        acted_at TEXT NOT NULL
      );
      INSERT INTO approval_logs_v2 SELECT * FROM approval_logs;
      DROP TABLE approval_logs;
      ALTER TABLE approval_logs_v2 RENAME TO approval_logs;
      COMMIT;
      PRAGMA foreign_keys = ON;
    `);
  }

  // Safe migration: copy legacy single attachments into leave_attachments if not yet present
  const legacyAttRows = db
    .prepare(
      `SELECT id, employee_id, attachment_name, attachment_mime, attachment_data, created_at
       FROM leave_requests
       WHERE attachment_data IS NOT NULL AND attachment_data != ''`
    )
    .all() as any[];
  if (legacyAttRows.length > 0) {
    const checkAtt = db.prepare('SELECT COUNT(*) as c FROM leave_attachments WHERE request_id = ?');
    const insertAtt = db.prepare(
      `INSERT INTO leave_attachments (id, request_id, file_name, mime_type, data_url, uploaded_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const r of legacyAttRows) {
      const existing = checkAtt.get(r.id) as { c: number };
      if (existing.c === 0) {
        insertAtt.run(
          `ATT-${r.id}-LEGACY`,
          r.id,
          r.attachment_name || 'attachment',
          r.attachment_mime || 'application/octet-stream',
          r.attachment_data,
          r.employee_id,
          r.created_at
        );
      }
    }
  }

  const wsCols = db.prepare(`PRAGMA table_info(work_settings)`).all() as Array<{ name: string }>;
  if (!wsCols.some((c) => c.name === 'company_name')) {
    db.exec(`ALTER TABLE work_settings ADD COLUMN company_name TEXT NOT NULL DEFAULT 'WorkLeave Enterprise'`);
  }
  if (!wsCols.some((c) => c.name === 'allow_over_quota_personal')) {
    db.exec(`ALTER TABLE work_settings ADD COLUMN allow_over_quota_personal INTEGER NOT NULL DEFAULT 1`);
  }
  if (!wsCols.some((c) => c.name === 'department_codes_json')) {
    db.exec(
      `ALTER TABLE work_settings ADD COLUMN department_codes_json TEXT NOT NULL DEFAULT '${JSON.stringify(
        DEFAULT_DEPARTMENT_CODES
      )}'`
    );
  }
  if (!wsCols.some((c) => c.name === 'saturday_half_day_enabled')) {
    db.exec(`ALTER TABLE work_settings ADD COLUMN saturday_half_day_enabled INTEGER NOT NULL DEFAULT 0`);
  }
  if (!wsCols.some((c) => c.name === 'saturday_work_start')) {
    db.exec(`ALTER TABLE work_settings ADD COLUMN saturday_work_start TEXT NOT NULL DEFAULT '08:00'`);
  }
  if (!wsCols.some((c) => c.name === 'saturday_work_end')) {
    db.exec(`ALTER TABLE work_settings ADD COLUMN saturday_work_end TEXT NOT NULL DEFAULT '12:00'`);
  }

  const empCols = db.prepare(`PRAGMA table_info(employees)`).all() as Array<{ name: string }>;
  if (!empCols.some((c) => c.name === 'employment_type')) {
    db.exec(
      `ALTER TABLE employees ADD COLUMN employment_type TEXT NOT NULL DEFAULT 'monthly' CHECK(employment_type IN ('monthly', 'daily'))`
    );
  }

  const settingsCount = db.prepare('SELECT COUNT(*) as c FROM work_settings').get() as { c: number };
  if (settingsCount.c === 0) {
    db.prepare(`INSERT INTO work_settings (id) VALUES (1)`).run();
  }

  // Ensure no legacy email/LINE notification logs remain
  db.prepare(`DELETE FROM notification_logs WHERE channel IN ('email', 'line')`).run();

  const empCount = db.prepare('SELECT COUNT(*) as c FROM employees').get() as { c: number };
  if (empCount.c === 0) {
    seedInitialData();
  }
}

function seedInitialData() {
  const defaultPinHash = hashPin('1234');
  const now = new Date().toISOString();

  // Sample accounts: 3 Employees, 2 Approvers, 1 HR, 1 Admin (Total 7)
  const coreEmployees = [
    {
      id: 'EMP001',
      fullName: 'สมชาย ใจดี',
      position: 'Senior Software Engineer',
      department: 'Engineering',
      role: 'employee',
      email: '',
      lineUserId: '',
      annual: 80,
      personal: 48,
      sick: 240,
    },
    {
      id: 'EMP002',
      fullName: 'ณัฐพล ศรีสวัสดิ์',
      position: 'UX/UI Designer',
      department: 'Engineering',
      role: 'employee',
      email: '',
      lineUserId: '',
      annual: 80,
      personal: 48,
      sick: 240,
    },
    {
      id: 'EMP003',
      fullName: 'กานดา พิทักษ์ธรรม',
      position: 'Sales Executive',
      department: 'Sales',
      role: 'employee',
      email: '',
      lineUserId: '',
      annual: 80,
      personal: 48,
      sick: 240,
    },
    {
      id: 'EMP004',
      fullName: 'วิภาดา รักงาน',
      position: 'Engineering Manager',
      department: 'Engineering',
      role: 'approver',
      email: 'wipada.mgr@company.co.th',
      lineUserId: '',
      annual: 96,
      personal: 48,
      sick: 240,
    },
    {
      id: 'EMP005',
      fullName: 'กิตติพงษ์ ชาญชัย',
      position: 'Sales Manager',
      department: 'Sales',
      role: 'approver',
      email: 'kittipong.sales@company.co.th',
      lineUserId: '',
      annual: 96,
      personal: 48,
      sick: 240,
    },
    {
      id: 'EMP006',
      fullName: 'ธนกร วัฒนากูล',
      position: 'HR Specialist',
      department: 'Human Resources',
      role: 'hr',
      email: 'hr@company.co.th',
      lineUserId: '',
      annual: 96,
      personal: 48,
      sick: 240,
    },
    {
      id: 'EMP007',
      fullName: 'นภัสสร ผู้ดูแลระบบ',
      position: 'System Administrator',
      department: 'IT & Admin',
      role: 'admin',
      email: 'form.ewcloud@gmail.com',
      lineUserId: '',
      annual: 120,
      personal: 48,
      sick: 240,
    },
  ];

  const insertEmp = db.prepare(`
    INSERT INTO employees (
      id, pin_hash, full_name, position, department, role, email, line_user_id,
      annual_quota_hours, personal_quota_hours, sick_quota_hours, active, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  `);

  const insertHoliday = db.prepare(`INSERT INTO holidays (id, date, name) VALUES (?, ?, ?)`);
  const insertChain = db.prepare(`
    INSERT INTO approval_chains (id, name, scope_type, scope_value, steps_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const tx = db.transaction(() => {
    for (const e of coreEmployees) {
      insertEmp.run(
        e.id,
        defaultPinHash,
        e.fullName,
        e.position,
        e.department,
        e.role,
        e.email,
        e.lineUserId,
        e.annual,
        e.personal,
        e.sick,
        now
      );
    }

    const holidays2026 = [
      ['HOL-01', '2026-01-01', 'วันขึ้นปีใหม่'],
      ['HOL-02', '2026-03-03', 'วันมาฆบูชา'],
      ['HOL-03', '2026-04-06', 'วันจักรี'],
      ['HOL-04', '2026-04-13', 'วันสงกรานต์'],
      ['HOL-05', '2026-04-14', 'วันสงกรานต์'],
      ['HOL-06', '2026-04-15', 'วันสงกรานต์'],
      ['HOL-07', '2026-05-01', 'วันแรงงานแห่งชาติ'],
      ['HOL-08', '2026-05-04', 'วันฉัตรมงคล'],
      ['HOL-09', '2026-06-03', 'วันเฉลิมพระชนมพรรษาพระราชินี'],
      ['HOL-10', '2026-07-28', 'วันเฉลิมพระชนมพรรษา ร.10'],
      ['HOL-11', '2026-08-12', 'วันแม่แห่งชาติ'],
      ['HOL-12', '2026-10-13', 'วันนวมินทรมหาราช'],
      ['HOL-13', '2026-10-23', 'วันปิยมหาราช'],
      ['HOL-14', '2026-12-05', 'วันพ่อแห่งชาติ'],
      ['HOL-15', '2026-12-10', 'วันรัฐธรรมนูญ'],
      ['HOL-16', '2026-12-31', 'วันสิ้นปี'],
    ];
    for (const [id, date, name] of holidays2026) {
      insertHoliday.run(id, date, name);
    }

    // Approver-only 1-step approval chains
    const chains = [
      {
        id: 'CHAIN-DEFAULT',
        name: 'สายอนุมัติมาตรฐาน (ฝ่ายบุคคล HR)',
        scopeType: 'default',
        scopeValue: '*',
        steps: [
          {
            stepOrder: 1,
            approverId: 'EMP006',
            approverName: 'ธนกร วัฒนากูล',
            approverPosition: 'HR Specialist',
            approverEmail: 'hr@company.co.th',
            label: 'ฝ่ายบุคคล (HR)',
          },
        ],
      },
      {
        id: 'CHAIN-ENG',
        name: 'สายอนุมัติแผนก Engineering',
        scopeType: 'department',
        scopeValue: 'Engineering',
        steps: [
          {
            stepOrder: 1,
            approverId: 'EMP004',
            approverName: 'วิภาดา รักงาน',
            approverPosition: 'Engineering Manager',
            approverEmail: 'wipada.mgr@company.co.th',
            label: 'Engineering Manager (ผู้อนุมัติ)',
          },
        ],
      },
      {
        id: 'CHAIN-SALES',
        name: 'สายอนุมัติแผนก Sales',
        scopeType: 'department',
        scopeValue: 'Sales',
        steps: [
          {
            stepOrder: 1,
            approverId: 'EMP005',
            approverName: 'กิตติพงษ์ ชาญชัย',
            approverPosition: 'Sales Manager',
            approverEmail: 'kittipong.sales@company.co.th',
            label: 'Sales Manager (ผู้อนุมัติ)',
          },
        ],
      },
    ];

    for (const c of chains) {
      insertChain.run(c.id, c.name, c.scopeType, c.scopeValue, JSON.stringify(c.steps), now);
    }

    const insertReq = db.prepare(`
      INSERT INTO leave_requests (
        id, employee_id, leave_type, start_datetime, end_datetime, total_hours, total_days,
        reason, attachment_name, attachment_mime, attachment_data, status, current_step, total_steps,
        chain_snapshot_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertLog = db.prepare(`
      INSERT INTO approval_logs (id, request_id, step_order, approver_id, approver_name, action, comment, acted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const engSteps = JSON.stringify(chains[1].steps);
    const salesSteps = JSON.stringify(chains[2].steps);

    // 1. EMP001 Approved Annual Leave (16h) by EMP004
    insertReq.run(
      'LV-2026-0001',
      'EMP001',
      'annual',
      '2026-10-15T08:00',
      '2026-10-16T17:00',
      16,
      2,
      'ลาพักผ่อนประจำปีกับครอบครัว ต่างจังหวัด',
      null,
      null,
      null,
      'approved',
      1,
      1,
      engSteps,
      '2026-10-01T09:30:00Z',
      '2026-10-01T14:00:00Z'
    );
    insertLog.run('LOG-1', 'LV-2026-0001', 0, 'EMP001', 'สมชาย ใจดี', 'submitted', 'ส่งคำขอลาพักร้อน', '2026-10-01T09:30:00Z');
    insertLog.run('LOG-2', 'LV-2026-0001', 1, 'EMP004', 'วิภาดา รักงาน', 'approved', 'ส่งมอบงานเรียบร้อย อนุมัติ', '2026-10-01T14:00:00Z');

    // 2. EMP001 Approved Personal Leave (3h) by EMP004
    insertReq.run(
      'LV-2026-0002',
      'EMP001',
      'personal',
      '2026-11-04T08:00',
      '2026-11-04T11:00',
      3,
      0.38,
      'ติดต่อทำหนังสือเดินทางและเอกสารราชการช่วงเช้า',
      null,
      null,
      null,
      'approved',
      1,
      1,
      engSteps,
      '2026-11-01T10:00:00Z',
      '2026-11-01T15:10:00Z'
    );
    insertLog.run('LOG-3', 'LV-2026-0002', 0, 'EMP001', 'สมชาย ใจดี', 'submitted', 'ยื่นลากิจ 3 ชม.', '2026-11-01T10:00:00Z');
    insertLog.run('LOG-4', 'LV-2026-0002', 1, 'EMP004', 'วิภาดา รักงาน', 'approved', 'อนุมัติครับ', '2026-11-01T15:10:00Z');

    // 3. EMP001 Pending Annual Leave waiting for Approver 1 (EMP004)
    insertReq.run(
      'LV-2026-0003',
      'EMP001',
      'annual',
      '2026-11-26T08:00',
      '2026-11-27T17:00',
      16,
      2,
      'ขอลาพักร้อนช่วงปลายเดือน พฤศจิกายน วางแผนส่งต่อ Sprint เรียบร้อย',
      null,
      null,
      null,
      'pending',
      1,
      1,
      engSteps,
      '2026-11-12T11:20:00Z',
      '2026-11-12T11:20:00Z'
    );
    insertLog.run('LOG-5', 'LV-2026-0003', 0, 'EMP001', 'สมชาย ใจดี', 'submitted', 'ส่งคำขอลาพักร้อน 2 วัน', '2026-11-12T11:20:00Z');

    // 4. EMP002 Pending Sick Leave waiting for Approver 1 (EMP004)
    insertReq.run(
      'LV-2026-0004',
      'EMP002',
      'sick',
      '2026-11-18T08:00',
      '2026-11-18T17:00',
      8,
      1,
      'มีอาการไข้หวัดและพบแพทย์ที่โรงพยาบาล',
      null,
      null,
      null,
      'pending',
      1,
      1,
      engSteps,
      '2026-11-16T08:15:00Z',
      '2026-11-16T08:15:00Z'
    );
    insertLog.run('LOG-6', 'LV-2026-0004', 0, 'EMP002', 'ณัฐพล ศรีสวัสดิ์', 'submitted', 'ขออนุญาตลาป่วย 1 วัน', '2026-11-16T08:15:00Z');

    // 5. EMP003 Pending Personal Leave waiting for Approver 2 (EMP005)
    insertReq.run(
      'LV-2026-0005',
      'EMP003',
      'personal',
      '2026-11-26T13:00',
      '2026-11-26T17:00',
      4,
      0.5,
      'ลากิจช่วงบ่ายเพื่อพาคุณแม่พบแพทย์ตามนัด',
      null,
      null,
      null,
      'pending',
      1,
      1,
      salesSteps,
      '2026-11-14T16:00:00Z',
      '2026-11-14T16:00:00Z'
    );
    insertLog.run('LOG-7', 'LV-2026-0005', 0, 'EMP003', 'กานดา พิทักษ์ธรรม', 'submitted', 'ขอลากิจครึ่งวันบ่าย', '2026-11-14T16:00:00Z');

    // 6. EMP003 Rejected Annual Leave by Approver 2 (EMP005)
    insertReq.run(
      'LV-2026-0006',
      'EMP003',
      'annual',
      '2026-11-20T08:00',
      '2026-11-21T17:00',
      8,
      1,
      'ขอลาพักร้อนวันศุกร์',
      null,
      null,
      null,
      'rejected',
      1,
      1,
      salesSteps,
      '2026-11-10T09:00:00Z',
      '2026-11-10T16:40:00Z'
    );
    insertLog.run('LOG-8', 'LV-2026-0006', 0, 'EMP003', 'กานดา พิทักษ์ธรรม', 'submitted', 'ส่งคำขอลาพักร้อน', '2026-11-10T09:00:00Z');
    insertLog.run('LOG-9', 'LV-2026-0006', 1, 'EMP005', 'กิตติพงษ์ ชาญชัย', 'rejected', 'ช่วงดังกล่าวมีนัดหมายปิดดีลลูกค้ารายใหญ่ ขอเลื่อนเป็นสัปดาห์ถัดไป', '2026-11-10T16:40:00Z');

  });

  tx();
}

export function mapEmployeeRow(row: any): EmployeePublic {
  return {
    id: row.id,
    fullName: row.full_name,
    position: row.position,
    department: row.department,
    role: row.role as EmployeeRole,
    employmentType: (row.employment_type === 'daily' ? 'daily' : 'monthly') as EmploymentType,
    email: row.email || '',
    lineUserId: row.line_user_id || '',
    annualQuotaHours: Number(row.annual_quota_hours),
    personalQuotaHours: Number(row.personal_quota_hours),
    sickQuotaHours: Number(row.sick_quota_hours),
    active: Boolean(row.active),
    createdAt: row.created_at,
  };
}

export function getWorkSettings(): WorkSettings {
  const row = db.prepare('SELECT * FROM work_settings WHERE id = 1').get() as any;
  let parsedCodes: string[] = DEFAULT_DEPARTMENT_CODES;
  try {
    const raw = JSON.parse(row.department_codes_json || '[]');
    if (Array.isArray(raw) && raw.length > 0) {
      parsedCodes = normalizeDepartmentCodes(raw);
    }
  } catch {
    parsedCodes = DEFAULT_DEPARTMENT_CODES;
  }
  return {
    companyName: row.company_name || 'WorkLeave Enterprise',
    workStart: row.work_start,
    workEnd: row.work_end,
    breakStart: row.break_start,
    breakEnd: row.break_end,
    hoursPerDay: Number(row.hours_per_day),
    workingDays: JSON.parse(row.working_days_json || '[1,2,3,4,5]'),
    saturdayHalfDayEnabled: Boolean(row.saturday_half_day_enabled),
    saturdayWorkStart: row.saturday_work_start || '08:00',
    saturdayWorkEnd: row.saturday_work_end || '12:00',
    defaultAnnualDays: Number(row.default_annual_days),
    defaultPersonalDays: Number(row.default_personal_days),
    defaultSickDays: Number(row.default_sick_days),
    allowOverQuotaPersonal:
      row.allow_over_quota_personal === undefined ? true : Boolean(row.allow_over_quota_personal),
    sheetsSpreadsheetId: row.sheets_spreadsheet_id || '',
    sheetsSpreadsheetTitle: row.sheets_spreadsheet_title || '',
    sheetsAutoSync: Boolean(row.sheets_auto_sync),
    sheetsLastSyncedAt: row.sheets_last_synced_at || null,
    lineEnabled: false,
    lineChannelToken: '',
    lineDefaultTargetId: '',
    lineWebhookUrl: '',
    emailEnabled: false,
    emailSenderLabel: row.email_sender_label || 'WorkLeave Notification',
    departmentCodes: parsedCodes,
  };
}

/**
 * Persists any newly entered department code(s) into work_settings.department_codes_json
 * (deduplicated case-insensitively and sorted A-Z) so they appear automatically in the datalist guide.
 */
export function registerDepartmentCodes(codes: Array<string | null | undefined>): void {
  const incoming = codes.map((c) => String(c || '').trim()).filter(Boolean);
  if (incoming.length === 0) return;

  const row = db.prepare('SELECT department_codes_json FROM work_settings WHERE id = 1').get() as
    | { department_codes_json?: string }
    | undefined;
  let current: string[] = DEFAULT_DEPARTMENT_CODES;
  try {
    const parsed = JSON.parse(row?.department_codes_json || '[]');
    if (Array.isArray(parsed)) current = parsed;
  } catch {
    current = DEFAULT_DEPARTMENT_CODES;
  }

  const normalizedCurrent = normalizeDepartmentCodes(current);
  const next = normalizeDepartmentCodes([...normalizedCurrent, ...incoming]);
  if (next.length !== normalizedCurrent.length) {
    db.prepare('UPDATE work_settings SET department_codes_json = ? WHERE id = 1').run(
      JSON.stringify(next)
    );
  }
}

/**
 * Computes the next unused sequential employee ID (e.g. EMP008) from existing IDs
 * so deleting a middle employee never causes a duplicate ID suggestion.
 */
export function getNextEmployeeId(): string {
  const rows = db.prepare('SELECT id FROM employees').all() as Array<{ id: string }>;
  let maxNum = 0;
  let padLen = 3;
  for (const r of rows) {
    const m = /^EMP(\d+)$/i.exec(r.id.trim());
    if (m) {
      const n = Number(m[1]);
      if (n > maxNum) {
        maxNum = n;
        padLen = Math.max(3, m[1].length);
      }
    }
  }
  return `EMP${String(maxNum + 1).padStart(padLen, '0')}`;
}

export function getHolidays(): Holiday[] {
  return db
    .prepare('SELECT id, date, name FROM holidays ORDER BY date ASC')
    .all() as Holiday[];
}

export function getApprovalChains(): ApprovalChain[] {
  const rows = db
    .prepare('SELECT * FROM approval_chains ORDER BY scope_type DESC, name ASC')
    .all() as any[];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    scopeType: r.scope_type,
    scopeValue: r.scope_value,
    steps: JSON.parse(r.steps_json),
    updatedAt: r.updated_at,
  }));
}

export function resolveApprovalChainForEmployee(emp: EmployeePublic): ApprovalStep[] {
  const chains = getApprovalChains();
  const matched =
    chains.find((c) => c.scopeType === 'employee' && c.scopeValue === emp.id) ||
    chains.find((c) => c.scopeType === 'position' && c.scopeValue === emp.position) ||
    chains.find((c) => c.scopeType === 'department' && c.scopeValue === emp.department) ||
    chains.find((c) => c.scopeType === 'default');

  const steps: ApprovalStep[] = matched ? [...matched.steps] : [];

  const getEmpStmt = db.prepare('SELECT * FROM employees WHERE id = ? AND active = 1');
  const resolved: ApprovalStep[] = [];
  for (const s of steps) {
    if (s.approverId === emp.id) continue;
    const appRow = getEmpStmt.get(s.approverId) as any;
    if (appRow) {
      resolved.push({
        stepOrder: resolved.length + 1,
        approverId: appRow.id,
        approverName: appRow.full_name,
        approverPosition: appRow.position,
        approverEmail: appRow.email || '',
        label: s.label || appRow.position,
      });
    }
  }

  // Fallback to HR first, then another approver or admin if no rule matches or requester is the sole approver
  if (resolved.length === 0) {
    const fallbackApprover = db
      .prepare(
        `SELECT * FROM employees WHERE id != ? AND active = 1 AND role IN ('hr', 'approver', 'admin') ORDER BY CASE WHEN role = 'hr' THEN 0 WHEN role = 'approver' THEN 1 ELSE 2 END, id ASC LIMIT 1`
      )
      .get(emp.id) as any;
    if (fallbackApprover) {
      resolved.push({
        stepOrder: 1,
        approverId: fallbackApprover.id,
        approverName: fallbackApprover.full_name,
        approverPosition: fallbackApprover.position,
        approverEmail: fallbackApprover.email || '',
        label:
          fallbackApprover.role === 'hr'
            ? 'ฝ่ายบุคคล (HR)'
            : fallbackApprover.role === 'admin'
              ? 'ผู้ดูแลระบบ (Admin)'
              : fallbackApprover.position,
      });
    }
  }

  return resolved;
}

export function getEmployeeBalances(employeeId: string): LeaveBalanceItem[] {
  const empRow = db.prepare('SELECT * FROM employees WHERE id = ?').get(employeeId) as any;
  if (!empRow) return [];

  const aggRows = db
    .prepare(
      `SELECT leave_type, status, COALESCE(SUM(total_hours), 0) as sum_hours
       FROM leave_requests
       WHERE employee_id = ? AND status IN ('approved', 'pending')
       GROUP BY leave_type, status`
    )
    .all(employeeId) as Array<{ leave_type: LeaveType; status: LeaveStatus; sum_hours: number }>;

  const totals: Record<LeaveType, { used: number; pending: number }> = {
    annual: { used: 0, pending: 0 },
    personal: { used: 0, pending: 0 },
    sick: { used: 0, pending: 0 },
  };

  for (const row of aggRows) {
    if (row.status === 'approved') totals[row.leave_type].used += Number(row.sum_hours);
    if (row.status === 'pending') totals[row.leave_type].pending += Number(row.sum_hours);
  }

  const quotas: Record<LeaveType, { label: string; quota: number }> = {
    annual: { label: 'ลาพักร้อน', quota: Number(empRow.annual_quota_hours) },
    personal: { label: 'ลากิจ', quota: Number(empRow.personal_quota_hours) },
    sick: { label: 'ลาป่วย', quota: Number(empRow.sick_quota_hours) },
  };

  return (['annual', 'personal', 'sick'] as LeaveType[]).map((type) => {
    const q = quotas[type].quota;
    const used = Math.round(totals[type].used * 100) / 100;
    const pending = Math.round(totals[type].pending * 100) / 100;
    const rawRemaining = Math.round((q - used - pending) * 100) / 100;
    const remaining = type === 'personal' ? rawRemaining : Math.max(0, rawRemaining);
    const overQuotaHours = Math.max(0, Math.round((used + pending - q) * 100) / 100);
    const usedOverQuotaHours = Math.max(0, Math.round((used - q) * 100) / 100);
    return {
      type,
      label: quotas[type].label,
      quotaHours: q,
      usedHours: used,
      pendingHours: pending,
      remainingHours: remaining,
      overQuotaHours,
      usedOverQuotaHours,
    };
  });
}

export function getLeaveRequestWithLogs(rows: any[]): LeaveRequestRecord[] {
  if (rows.length === 0) return [];
  const logStmt = db.prepare(
    'SELECT * FROM approval_logs WHERE request_id = ? ORDER BY acted_at ASC'
  );
  const attStmt = db.prepare(
    'SELECT id, file_name, mime_type, created_at FROM leave_attachments WHERE request_id = ? ORDER BY created_at ASC'
  );

  return rows.map((r) => {
    const logs = (logStmt.all(r.id) as any[]).map(
      (l): ApprovalLog => ({
        id: l.id,
        requestId: l.request_id,
        stepOrder: Number(l.step_order),
        approverId: l.approver_id,
        approverName: l.approver_name,
        action: l.action,
        comment: l.comment,
        actedAt: l.acted_at,
      })
    );
    const attachments = (attStmt.all(r.id) as any[]).map(
      (a): LeaveAttachmentMeta => ({
        id: a.id,
        fileName: a.file_name,
        mimeType: a.mime_type,
        createdAt: a.created_at,
      })
    );
    const firstAtt = attachments[0] || null;
    return {
      id: r.id,
      employeeId: r.employee_id,
      employeeName: r.employee_name,
      employeePosition: r.employee_position,
      employeeDepartment: r.employee_department,
      employmentType: (r.employee_employment_type === 'daily' ? 'daily' : 'monthly') as EmploymentType,
      leaveType: r.leave_type,
      startDatetime: r.start_datetime,
      endDatetime: r.end_datetime,
      totalHours: Number(r.total_hours),
      totalDays: Number(r.total_days),
      reason: r.reason,
      attachmentName:
        attachments.length > 1
          ? `${firstAtt?.fileName} (+${attachments.length - 1} ไฟล์)`
          : firstAtt?.fileName || r.attachment_name || null,
      attachmentMime: firstAtt?.mimeType || r.attachment_mime || null,
      hasAttachment: attachments.length > 0 || Boolean(r.attachment_data),
      attachments,
      status: r.status,
      currentStep: Number(r.current_step),
      totalSteps: Number(r.total_steps),
      chainSnapshot: JSON.parse(r.chain_snapshot_json || '[]'),
      logs,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  });
}

export function enqueueSheetsSync(eventType: string, payload: unknown) {
  const id = `SYNC-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  db.prepare(
    `INSERT INTO sheets_sync_queue (id, event_type, payload_json, status, created_at)
     VALUES (?, ?, ?, 'pending', ?)`
  ).run(id, eventType, JSON.stringify(payload), new Date().toISOString());
}

export function getSyncQueueStatus(): SyncQueueStatus {
  const settings = getWorkSettings();
  const countRow = db
    .prepare(`SELECT COUNT(*) as c FROM sheets_sync_queue WHERE status = 'pending'`)
    .get() as { c: number };
  const recent = db
    .prepare(
      `SELECT id, event_type, status, created_at, synced_at, error_message
       FROM sheets_sync_queue ORDER BY created_at DESC LIMIT 12`
    )
    .all() as any[];

  return {
    pendingCount: countRow.c,
    lastSyncedAt: settings.sheetsLastSyncedAt,
    recentItems: recent.map((r) => ({
      id: r.id,
      eventType: r.event_type,
      status: r.status,
      createdAt: r.created_at,
      syncedAt: r.synced_at,
      errorMessage: r.error_message,
    })),
  };
}
