import { existsSync, rmSync } from 'fs'
import log from 'electron-log/main'
import { getDb, type Db } from '../db/database'
import { dataPath } from '../paths'
import { createSafetyBackup } from './backup'
import type { StudentDeletePreview } from '@shared/types'

/**
 * Deleting a student removes everything that belongs to them.
 *
 * The schema declares ON DELETE CASCADE for guardians and fee plans, but sql.js
 * resets `PRAGMA foreign_keys` every time the database is exported (i.e. on
 * every save), so those cascades never actually ran: deleting a student left
 * their payments, allocations, fee plan, installments, guardians and cheques
 * behind. Every row is therefore deleted explicitly here, and
 * `purgeDeletedStudentsData` removes what earlier deletions left behind.
 */

const inClause = (ids: number[]): string => ids.map(() => '?').join(',')
const now = (): string => new Date().toISOString()

export function studentDeletePreview(id: number): StudentDeletePreview {
  const db = getDb()
  const s = db.get<{ admission_no: string; first_name: string; last_name: string | null }>(
    'SELECT admission_no, first_name, last_name FROM students WHERE id = ?',
    [id]
  )
  if (!s) throw new Error('Student not found')
  const pay = db.get<{ n: number; active: number; total: number }>(
    `SELECT COUNT(*) AS n, COALESCE(SUM(is_cancelled = 0), 0) AS active,
            COALESCE(SUM(CASE WHEN is_cancelled = 0 THEN amount ELSE 0 END), 0) AS total
     FROM payments WHERE student_id = ?`,
    [id]
  )
  const count = (sql: string): number => db.get<{ c: number }>(sql, [id])?.c ?? 0
  return {
    studentName: [s.first_name, s.last_name].filter(Boolean).join(' '),
    admissionNo: s.admission_no,
    payments: pay?.n ?? 0,
    activePayments: pay?.active ?? 0,
    activePaymentsTotal: pay?.total ?? 0,
    cancelledPayments: (pay?.n ?? 0) - (pay?.active ?? 0),
    hasFeePlan: count('SELECT COUNT(*) AS c FROM fee_plans WHERE student_id = ?') > 0,
    guardians: count('SELECT COUNT(*) AS c FROM guardians WHERE student_id = ?'),
    cheques: count('SELECT COUNT(*) AS c FROM postdated_cheques WHERE student_id = ?')
  }
}

/** Delete students and every row linked to them, inside the caller's
 *  transaction. Returns the receipt numbers of the payments removed. */
export function deleteStudentsData(d: Db, studentIds: number[]): string[] {
  if (studentIds.length === 0) return []
  const ids = inClause(studentIds)
  const receipts = d
    .all<{ receipt_no: string }>(`SELECT receipt_no FROM payments WHERE student_id IN (${ids})`, studentIds)
    .map((r) => r.receipt_no)
  const plans = `SELECT id FROM fee_plans WHERE student_id IN (${ids})`
  const installments = `SELECT id FROM fee_installments WHERE fee_plan_id IN (${plans})`
  d.run(`DELETE FROM payment_allocations WHERE payment_id IN (SELECT id FROM payments WHERE student_id IN (${ids}))`, studentIds)
  d.run(`DELETE FROM payment_allocations WHERE installment_id IN (${installments})`, studentIds)
  d.run(`DELETE FROM payments WHERE student_id IN (${ids})`, studentIds)
  d.run(`DELETE FROM fee_installments WHERE fee_plan_id IN (${plans})`, studentIds)
  d.run(`DELETE FROM fee_plans WHERE student_id IN (${ids})`, studentIds)
  d.run(`DELETE FROM guardians WHERE student_id IN (${ids})`, studentIds)
  d.run(`DELETE FROM postdated_cheques WHERE student_id IN (${ids})`, studentIds)
  d.run(`DELETE FROM students WHERE id IN (${ids})`, studentIds)
  return receipts
}

/** Remove the exported receipt PDFs of deleted payments (best-effort). */
export function deleteReceiptFiles(receiptNos: string[]): void {
  for (const no of receiptNos) {
    const file = dataPath('receipts', `${no.replace(/[\\/:*?"<>|]/g, '-')}.pdf`)
    try {
      if (existsSync(file)) rmSync(file, { force: true })
    } catch (e) {
      log.warn(`Could not delete receipt file ${file}:`, e)
    }
  }
}

/** Delete one student and everything that belongs to them, after a safety backup. */
export function deleteStudentEverything(id: number): void {
  const preview = studentDeletePreview(id) // throws if the student does not exist
  createSafetyBackup('pre-delete')
  const receipts = getDb().transaction((d) => {
    const r = deleteStudentsData(d, [id])
    d.run('INSERT INTO audit_log (user_id, action, entity, entity_id, details, created_at) VALUES (1, ?, ?, ?, ?, ?)', [
      'student-delete',
      'student',
      id,
      JSON.stringify(preview),
      now()
    ])
    return r
  })
  deleteReceiptFiles(receipts)
  log.info(`Deleted student ${preview.admissionNo} with ${preview.payments} payment(s)`)
}

export interface PurgeCounts {
  payments: number
  allocations: number
  feePlans: number
  installments: number
  guardians: number
  cheques: number
}

const ORPHAN = {
  payments: 'SELECT id FROM payments WHERE student_id NOT IN (SELECT id FROM students)',
  plans: 'SELECT id FROM fee_plans WHERE student_id NOT IN (SELECT id FROM students)'
}

/** Count what deleted students left behind (rows pointing at a student that no
 *  longer exists). Student ids are AUTOINCREMENT, so they are never reused. */
export function countDeletedStudentsData(): PurgeCounts {
  const db = getDb()
  const c = (sql: string): number => db.get<{ c: number }>(sql)?.c ?? 0
  return {
    payments: c(`SELECT COUNT(*) AS c FROM (${ORPHAN.payments})`),
    allocations: c(
      `SELECT COUNT(*) AS c FROM payment_allocations WHERE payment_id IN (${ORPHAN.payments})
         OR payment_id NOT IN (SELECT id FROM payments)`
    ),
    feePlans: c(`SELECT COUNT(*) AS c FROM (${ORPHAN.plans})`),
    installments: c(
      `SELECT COUNT(*) AS c FROM fee_installments WHERE fee_plan_id IN (${ORPHAN.plans})
         OR fee_plan_id NOT IN (SELECT id FROM fee_plans)`
    ),
    guardians: c('SELECT COUNT(*) AS c FROM guardians WHERE student_id NOT IN (SELECT id FROM students)'),
    cheques: c('SELECT COUNT(*) AS c FROM postdated_cheques WHERE student_id IS NOT NULL AND student_id NOT IN (SELECT id FROM students)')
  }
}

/** Remove everything that deleted students left behind. Takes a `pre-cleanup`
 *  backup first, records the counts in the audit log, and does nothing (no
 *  backup, no write) when there is nothing to remove. */
export function purgeDeletedStudentsData(): PurgeCounts | null {
  const counts = countDeletedStudentsData()
  if (Object.values(counts).every((n) => n === 0)) return null
  createSafetyBackup('pre-cleanup')
  const receipts = getDb().transaction((d) => {
    const r = d.all<{ receipt_no: string }>(`SELECT receipt_no FROM payments WHERE id IN (${ORPHAN.payments})`).map((x) => x.receipt_no)
    d.run(`DELETE FROM payment_allocations WHERE payment_id IN (${ORPHAN.payments}) OR payment_id NOT IN (SELECT id FROM payments)`)
    d.run(`DELETE FROM payments WHERE id IN (${ORPHAN.payments})`)
    // Installments of orphaned plans (and of plans already gone) — only those no
    // remaining payment points at.
    const deadInstallments = `SELECT id FROM fee_installments WHERE (fee_plan_id IN (${ORPHAN.plans}) OR fee_plan_id NOT IN (SELECT id FROM fee_plans))
                               AND id NOT IN (SELECT installment_id FROM payment_allocations WHERE installment_id IS NOT NULL)`
    d.run(`DELETE FROM fee_installments WHERE id IN (${deadInstallments})`)
    d.run(`DELETE FROM fee_plans WHERE id IN (${ORPHAN.plans}) AND id NOT IN (SELECT fee_plan_id FROM fee_installments)`)
    d.run('DELETE FROM guardians WHERE student_id NOT IN (SELECT id FROM students)')
    d.run('DELETE FROM postdated_cheques WHERE student_id IS NOT NULL AND student_id NOT IN (SELECT id FROM students)')
    d.run('INSERT INTO audit_log (user_id, action, entity, details, created_at) VALUES (1, ?, ?, ?, ?)', [
      'cleanup-deleted-students',
      'student',
      JSON.stringify(counts),
      now()
    ])
    return r
  })
  deleteReceiptFiles(receipts)
  log.info('Removed data left behind by deleted students:', counts)
  return counts
}
