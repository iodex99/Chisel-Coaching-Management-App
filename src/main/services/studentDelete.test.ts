import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import initSqlJs from 'sql.js'

// Deleting a student removes everything recorded for them. Before this fix the
// schema's ON DELETE CASCADE never ran (sql.js resets PRAGMA foreign_keys on every
// save), so deleted students left payments, fee plans, guardians and cheques
// behind; `purgeDeletedStudentsData` cleans that up after sign-in.
vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => process.cwd(), getPath: () => process.cwd() },
  shell: { openPath: async () => '' }
}))
vi.mock('electron-log/main', () => ({
  default: { info: () => undefined, warn: () => undefined, error: () => undefined }
}))

import * as auth from './auth'
import * as students from './student'
import * as fees from './fee'
import * as payments from './payment'
import * as pdc from './pdc'
import * as dashboard from './dashboard'
import * as demo from './demo'
import * as backup from './backup'
import { setupTestAuth, testLogin } from './testAuth'
import { studentDeletePreview, countDeletedStudentsData, purgeDeletedStudentsData } from './studentPurge'
import { todayISO } from './fy'
import { getDb, isOpen, flushCurrent, decryptFile } from '../db/database'
import { readKeyfile, dataKeyOf, type KeyfileV2 } from '../db/keyfile'
import { ensureDataDirs, dataPath } from '../paths'

const dirs: string[] = []
let n = 0
type Row = Record<string, unknown>

beforeEach(async () => {
  if (isOpen()) {
    await flushCurrent()
    auth.logout()
  }
  const d = mkdtempSync(join(tmpdir(), 'chisel-sdel-'))
  dirs.push(d)
  process.env.CHISEL_DATA_DIR = d
  ensureDataDirs()
  await setupTestAuth()
})

afterAll(async () => {
  if (isOpen()) {
    await flushCurrent()
    auth.logout()
  }
  delete process.env.CHISEL_DATA_DIR
  for (const d of dirs) {
    try { rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) } catch { /* best-effort temp cleanup */ }
  }
})

/** A student with everything: guardians, plan, allocated + unallocated + cancelled payments, a cheque, a receipt PDF. */
function fullStudent(name: string): { id: number; receiptNos: string[]; paidActive: number } {
  const id = students.createStudent({
    admissionNo: `${name}-${++n}`,
    firstName: name,
    lastName: 'Test',
    status: 'active',
    guardians: [
      { name: `${name} Parent`, relation: 'Father', phone: '9800000001' },
      { name: `${name} Parent 2`, relation: 'Mother', phone: '9800000002' }
    ]
  }).id
  const plan = fees.saveFeePlan(id, {
    name: 'Course fee',
    totalAmount: 3_000_000,
    discount: 0,
    installments: [{ dueAmount: 1_000_000 }, { dueAmount: 2_000_000 }]
  })
  const today = todayISO()
  const p1 = payments.recordPayment({ studentId: id, amount: 1_000_000, paymentDate: today, mode: 'cash', allocations: [{ installmentId: plan.installments[0].id, amount: 1_000_000 }] })
  const p2 = payments.recordPayment({ studentId: id, amount: 50_000, paymentDate: today, mode: 'upi' })
  const p3 = payments.recordPayment({ studentId: id, amount: 70_000, paymentDate: today, mode: 'cash', allocations: [{ installmentId: plan.installments[1].id, amount: 70_000 }] })
  payments.cancelPayment(p3.id, 'typo')
  pdc.createPdc({ studentId: id, amount: 2_000_000, chequeNo: '000123', bank: 'HDFC', depositDate: '2027-01-10' })
  for (const p of [p1, p2]) writeFileSync(receiptFile(p.receiptNo), 'pdf')
  return { id, receiptNos: [p1.receiptNo, p2.receiptNo, p3.receiptNo], paidActive: 1_050_000 }
}

const receiptFile = (no: string): string => dataPath('receipts', `${no.replace(/[\\/:*?"<>|]/g, '-')}.pdf`)

const STUDENT_TABLES = ['students', 'guardians', 'fee_plans', 'fee_installments', 'payments', 'payment_allocations', 'postdated_cheques']
/** All rows of the student-related tables, for "nothing else changed" checks. */
function dump(): Record<string, Row[]> {
  const out: Record<string, Row[]> = {}
  for (const t of STUDENT_TABLES) out[t] = getDb().all(`SELECT * FROM "${t}" ORDER BY id`)
  return out
}
const rowsFor = (studentId: number): Record<string, number> => {
  const c = (sql: string): number => getDb().get<{ c: number }>(sql, [studentId])?.c ?? 0
  return {
    students: c('SELECT COUNT(*) AS c FROM students WHERE id = ?'),
    guardians: c('SELECT COUNT(*) AS c FROM guardians WHERE student_id = ?'),
    feePlans: c('SELECT COUNT(*) AS c FROM fee_plans WHERE student_id = ?'),
    installments: c('SELECT COUNT(*) AS c FROM fee_installments WHERE fee_plan_id IN (SELECT id FROM fee_plans WHERE student_id = ?)'),
    payments: c('SELECT COUNT(*) AS c FROM payments WHERE student_id = ?'),
    cheques: c('SELECT COUNT(*) AS c FROM postdated_cheques WHERE student_id = ?')
  }
}
/** Delete only the student row — what every earlier version actually did. */
function oldStyleDelete(id: number): void {
  getDb().transaction((d) => d.run('DELETE FROM students WHERE id = ?', [id]))
}

describe('deleting a student', () => {
  it('the warning lists exactly what will be removed', () => {
    const s = fullStudent('Asha')
    expect(studentDeletePreview(s.id)).toMatchObject({
      studentName: 'Asha Test',
      payments: 3,
      activePayments: 2,
      activePaymentsTotal: 1_050_000,
      cancelledPayments: 1,
      hasFeePlan: true,
      guardians: 2,
      cheques: 1
    })
    expect(() => studentDeletePreview(999_999)).toThrow(/not found/)
  })

  it('removes the student and everything recorded for them — and nothing of anyone else', () => {
    const keep = fullStudent('Keep')
    const del = fullStudent('Gone')
    const before = dump()
    const dashBefore = dashboard.getDashboard()

    students.deleteStudent(del.id)

    expect(rowsFor(del.id)).toEqual({ students: 0, guardians: 0, feePlans: 0, installments: 0, payments: 0, cheques: 0 })
    expect(countDeletedStudentsData()).toEqual({ payments: 0, allocations: 0, feePlans: 0, installments: 0, guardians: 0, cheques: 0 })
    // Every row of the other student is exactly as it was.
    const after = dump()
    for (const t of STUDENT_TABLES) {
      const kept = before[t].filter((r) => after[t].some((x) => x.id === r.id))
      expect(after[t]).toEqual(kept) // only rows were removed; none changed
    }
    expect(rowsFor(keep.id)).toEqual({ students: 1, guardians: 2, feePlans: 1, installments: 2, payments: 3, cheques: 1 })
    const keepPayments = (d: Record<string, Row[]>): Row[] => d.payments.filter((r) => r.student_id === keep.id)
    expect(keepPayments(after)).toEqual(keepPayments(before))
    const keepAlloc = (d: Record<string, Row[]>): Row[] =>
      d.payment_allocations.filter((a) => keepPayments(d).some((p) => p.id === a.payment_id))
    expect(keepAlloc(after)).toEqual(keepAlloc(before))
    // Collections drop by exactly the deleted student's active payments.
    const dashAfter = dashboard.getDashboard()
    expect(dashBefore.todayCollection - dashAfter.todayCollection).toBe(del.paidActive)
    expect(dashBefore.totalOutstanding - dashAfter.totalOutstanding).toBe(3_000_000 - 1_000_000)
    expect(payments.listPayments({ cancelled: 'all' }).every((p) => p.studentId !== del.id)).toBe(true)
    // Receipt PDFs of the deleted payments are gone; the other student's stay.
    for (const r of del.receiptNos) expect(existsSync(receiptFile(r))).toBe(false)
    expect(existsSync(receiptFile(keep.receiptNos[0]))).toBe(true)
    // Audited, with what was removed.
    const audit = getDb().get<{ details: string }>("SELECT details FROM audit_log WHERE action = 'student-delete' AND entity_id = ?", [del.id])
    expect(JSON.parse(audit!.details)).toMatchObject({ payments: 3, cheques: 1 })
  })

  it('takes a restorable backup first that still holds the student', async () => {
    const del = fullStudent('Backed')
    students.deleteStudent(del.id)
    const b = backup.listBackups().find((x) => x.name.startsWith('pre-delete-'))
    expect(b).toBeTruthy()
    const SQL = await initSqlJs({ wasmBinary: readFileSync(join(process.cwd(), 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm')).buffer as ArrayBuffer })
    const bytes = decryptFile(dataPath('backups', b!.name, 'chisel.db'), dataKeyOf(readKeyfile() as KeyfileV2))!
    const db = new SQL.Database(bytes)
    expect(db.exec(`SELECT COUNT(*) FROM payments WHERE student_id = ${del.id}`)[0].values[0][0]).toBe(3)
    db.close()
  })

  it('keeps only the 10 newest pre-delete backups', () => {
    for (let i = 0; i < 12; i++) students.deleteStudent(students.createStudent({ admissionNo: `B-${++n}`, firstName: 'B', status: 'active', guardians: [] }).id)
    expect(backup.listBackups().filter((x) => x.name.startsWith('pre-delete-'))).toHaveLength(10)
  })

  it('a student with nothing recorded is deleted too; an unknown id is refused', () => {
    const id = students.createStudent({ admissionNo: `P-${++n}`, firstName: 'Plain', status: 'active', guardians: [] }).id
    students.deleteStudent(id)
    expect(rowsFor(id).students).toBe(0)
    expect(() => students.deleteStudent(id)).toThrow(/not found/)
  })

  it('cheques with no student are never touched', () => {
    pdc.createPdc({ amount: 5000, depositDate: '2027-01-01', bank: 'SBI' })
    students.deleteStudent(fullStudent('X').id)
    expect(purgeDeletedStudentsData()).toBeNull()
    expect(getDb().get<{ c: number }>('SELECT COUNT(*) AS c FROM postdated_cheques WHERE student_id IS NULL')?.c).toBe(1)
  })
})

describe('cleaning up what earlier versions left behind', () => {
  it('removes every leftover of deleted students, keeps everyone else, backs up first, and is idempotent', () => {
    const keep = fullStudent('Stay')
    const a = fullStudent('OldA')
    const b = fullStudent('OldB')
    oldStyleDelete(a.id)
    oldStyleDelete(b.id)
    const keepBefore = dump()
    expect(countDeletedStudentsData()).toEqual({ payments: 6, allocations: 4, feePlans: 2, installments: 4, guardians: 4, cheques: 2 })

    const counts = purgeDeletedStudentsData()
    expect(counts).toEqual({ payments: 6, allocations: 4, feePlans: 2, installments: 4, guardians: 4, cheques: 2 })
    expect(countDeletedStudentsData()).toEqual({ payments: 0, allocations: 0, feePlans: 0, installments: 0, guardians: 0, cheques: 0 })
    expect(rowsFor(keep.id)).toEqual({ students: 1, guardians: 2, feePlans: 1, installments: 2, payments: 3, cheques: 1 })
    // Nothing that belongs to an existing student changed.
    const after = dump()
    for (const t of STUDENT_TABLES) {
      const kept = keepBefore[t].filter((r) => after[t].some((x) => x.id === r.id))
      expect(after[t]).toEqual(kept)
    }
    for (const r of [...a.receiptNos, ...b.receiptNos]) expect(existsSync(receiptFile(r))).toBe(false)
    expect(backup.listBackups().filter((x) => x.name.startsWith('pre-cleanup-'))).toHaveLength(1)
    expect(getDb().get<{ c: number }>("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'cleanup-deleted-students'")?.c).toBe(1)

    // A second run finds nothing: no write, no backup.
    expect(purgeDeletedStudentsData()).toBeNull()
    expect(backup.listBackups().filter((x) => x.name.startsWith('pre-cleanup-'))).toHaveLength(1)
  })

  it('runs automatically when the user signs in', async () => {
    const del = fullStudent('Signin')
    oldStyleDelete(del.id)
    await flushCurrent()
    auth.logout()
    await testLogin()
    expect(countDeletedStudentsData()).toEqual({ payments: 0, allocations: 0, feePlans: 0, installments: 0, guardians: 0, cheques: 0 })
    expect(payments.listPayments({ cancelled: 'all' }).some((p) => p.studentId === del.id)).toBe(false)
  })

  it('dues and collections no longer count deleted students', () => {
    const del = fullStudent('Dues')
    const before = dashboard.getDashboard()
    oldStyleDelete(del.id)
    purgeDeletedStudentsData()
    const after = dashboard.getDashboard()
    expect(before.todayCollection - after.todayCollection).toBe(del.paidActive)
    expect(fees.listFeeSummaries().some((s) => s.studentId === del.id)).toBe(false)
  })
})

describe('removing sample data', () => {
  it('leaves nothing behind', async () => {
    await demo.seedDemoData()
    demo.removeSampleData()
    expect(countDeletedStudentsData()).toEqual({ payments: 0, allocations: 0, feePlans: 0, installments: 0, guardians: 0, cheques: 0 })
    expect(getDb().get<{ c: number }>('SELECT COUNT(*) AS c FROM account_vendor_limits WHERE account_id NOT IN (SELECT id FROM accounts)')?.c).toBe(0)
  })
})
