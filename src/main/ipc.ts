import { app, ipcMain, shell, dialog, BrowserWindow } from 'electron'
import { existsSync, copyFileSync, cpSync } from 'fs'
import { join } from 'path'
import { z, type ZodTypeAny } from 'zod'
import { resolveDataDir, ensureDataDirs } from './paths'
import { isOpen } from './db/database'
import * as auth from './services/auth'
import * as twoFactor from './services/twoFactor'
import * as accounts from './services/account'
import * as batches from './services/batch'
import * as students from './services/student'
import * as studentPurge from './services/studentPurge'
import * as fees from './services/fee'
import * as settings from './services/settings'
import * as payments from './services/payment'
import * as receipts from './services/receipt'
import * as dashboard from './services/dashboard'
import * as expenses from './services/expense'
import * as reports from './services/report'
import * as backup from './services/backup'
import * as updater from './services/update'
import * as importer from './services/import'
import * as demo from './services/demo'
import * as schools from './services/school'
import * as pdc from './services/pdc'
import {
  setupSchema,
  loginSchema,
  legacyUnlockSchema,
  restoreDamagedSchema,
  verifyCodeSchema,
  beginEnrollSchema,
  confirmEnrollSchema,
  idSchema,
  accountInputSchema,
  accountUpdateSchema,
  batchInputSchema,
  batchUpdateSchema,
  studentInputSchema,
  studentUpdateSchema,
  studentFilterSchema,
  feePlanSaveSchema,
  studentIdSchema,
  instituteProfileSchema,
  paymentInputSchema,
  paymentFilterSchema,
  cancelPaymentSchema,
  paymentIdSchema,
  upcomingSchema,
  expenseCategoryInputSchema,
  expenseCategoryUpdateSchema,
  vendorInputSchema,
  vendorUpdateSchema,
  expenseInputSchema,
  expenseUpdateSchema,
  expenseFilterSchema,
  vendorLimitInfoSchema,
  reportRequestSchema,
  backupNameSchema,
  autoBackupSchema,
  schoolInputSchema,
  schoolUpdateSchema,
  pdcInputSchema,
  pdcStatusSchema,
  pdcFilterSchema,
  pdcDueSchema
} from '@shared/schemas'

type Handler<I> = (input: I) => unknown

function parse<S extends ZodTypeAny>(schema: S, raw: unknown): z.infer<S> {
  const parsed = schema.safeParse(raw)
  if (!parsed.success) {
    throw new Error(parsed.error.issues.map((i) => i.message).join('; '))
  }
  return parsed.data
}

/** Register a handler with optional Zod validation of the payload. */
function handle<S extends ZodTypeAny>(channel: string, schema: S, fn: Handler<z.infer<S>>): void
function handle(channel: string, schema: null, fn: Handler<unknown>): void
function handle(channel: string, schema: ZodTypeAny | null, fn: Handler<unknown>): void {
  ipcMain.handle(channel, async (_event, raw) => fn(schema ? parse(schema, raw) : raw))
}

/** Like `handle`, but requires a fully-authenticated session first. */
function handleAuthed<S extends ZodTypeAny>(channel: string, schema: S, fn: Handler<z.infer<S>>): void
function handleAuthed(channel: string, schema: null, fn: Handler<unknown>): void
function handleAuthed(channel: string, schema: ZodTypeAny | null, fn: Handler<unknown>): void {
  ipcMain.handle(channel, async (_event, raw) => {
    auth.requireSession()
    return fn(schema ? parse(schema, raw) : raw)
  })
}

/** Register all IPC handlers. Each feature domain adds its handlers here. */
export function registerIpc(): void {
  handle('app:getVersion', null, () => app.getVersion())
  handle('app:getDataDir', null, () => resolveDataDir())
  handle('app:openDataDir', null, () => shell.openPath(resolveDataDir()))

  // Import a data folder copied from another computer (used before signing in,
  // so the user can move their data without hand-navigating AppData).
  handle('app:importData', null, async () => {
    if (isOpen()) throw new Error('Please sign out before importing data from another computer.')
    const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    const res = await dialog.showOpenDialog(win, {
      title: 'Select your Chisel “data” folder (from the other computer / USB drive)',
      properties: ['openDirectory']
    })
    if (res.canceled || res.filePaths.length === 0) return { imported: false, message: 'Cancelled.' }
    const src = res.filePaths[0]
    if (!existsSync(join(src, 'keyfile.json')) || !existsSync(join(src, 'chisel.db'))) {
      throw new Error('That folder is not a Chisel data folder — it must contain keyfile.json and chisel.db.')
    }
    const dest = resolveDataDir()
    ensureDataDirs()
    copyFileSync(join(src, 'keyfile.json'), join(dest, 'keyfile.json'))
    copyFileSync(join(src, 'chisel.db'), join(dest, 'chisel.db'))
    for (const sub of ['receipts', 'backups']) {
      if (existsSync(join(src, sub))) cpSync(join(src, sub), join(dest, sub), { recursive: true })
    }
    return { imported: true, message: 'Data imported. Sign in with your authenticator app (or a recovery code).' }
  })

  // Authentication & session
  handle('auth:getState', null, () => auth.getAuthState())
  handle('auth:beginSetup', null, () => auth.beginSetup())
  handle('auth:setup', setupSchema, (i) => auth.setup(i))
  handle('auth:login', loginSchema, (i) => auth.login(i))
  handle('auth:unlockLegacy', legacyUnlockSchema, (i) => auth.unlockLegacy(i))
  handle('auth:restoreDamaged', restoreDamagedSchema, (i) => auth.restoreDamaged(i))
  handle('auth:logout', null, () => auth.logout())
  handleAuthed('auth:verifyCode', verifyCodeSchema, (i) => auth.verifyCode(i.code))

  // Two-factor authentication
  handle('twofactor:beginEnroll', beginEnrollSchema, (i) => {
    auth.requireStage('pending-enroll', 'authenticated')
    return twoFactor.beginEnroll(i.label, auth.accountName())
  })
  handle('twofactor:confirmEnroll', confirmEnrollSchema, (i) => {
    auth.requireStage('pending-enroll', 'authenticated')
    const result = twoFactor.confirmEnroll(i.secret, i.label, i.code)
    auth.noteEnrollment()
    return result
  })
  handle('twofactor:generateRecoveryCodes', null, () => {
    auth.requireStage('authenticated')
    return twoFactor.generateRecoveryCodes()
  })
  handle('twofactor:status', null, () => {
    auth.requireStage('authenticated')
    return twoFactor.status()
  })
  handle('twofactor:removeAuthenticator', idSchema, (i) => {
    auth.requireStage('authenticated')
    twoFactor.removeAuthenticator(i.id)
  })

  // Accounts
  handleAuthed('accounts:list', null, () => accounts.listAccounts())
  handleAuthed('accounts:create', accountInputSchema, (i) => accounts.createAccount(i))
  handleAuthed('accounts:update', accountUpdateSchema, (i) => accounts.updateAccount(i.id, i.input))
  handleAuthed('accounts:remove', idSchema, (i) => accounts.deleteAccount(i.id))

  // Batches
  handleAuthed('batches:list', null, () => batches.listBatches())
  handleAuthed('batches:create', batchInputSchema, (i) => batches.createBatch(i))
  handleAuthed('batches:update', batchUpdateSchema, (i) => batches.updateBatch(i.id, i.input))
  handleAuthed('batches:remove', idSchema, (i) => batches.deleteBatch(i.id))

  // Schools (school master)
  handleAuthed('schools:list', null, () => schools.listSchools())
  handleAuthed('schools:create', schoolInputSchema, (i) => schools.createSchool(i))
  handleAuthed('schools:update', schoolUpdateSchema, (i) => schools.updateSchool(i.id, i.input))
  handleAuthed('schools:remove', idSchema, (i) => schools.deleteSchool(i.id))

  // Students
  handleAuthed('students:list', studentFilterSchema, (i) => students.listStudents(i))
  handleAuthed('students:get', idSchema, (i) => students.getStudent(i.id))
  handleAuthed('students:create', studentInputSchema, (i) => students.createStudent(i))
  handleAuthed('students:update', studentUpdateSchema, (i) => students.updateStudent(i.id, i.input))
  handleAuthed('students:remove', idSchema, (i) => students.deleteStudent(i.id))
  handleAuthed('students:deletePreview', idSchema, (i) => studentPurge.studentDeletePreview(i.id))
  handleAuthed('students:nextAdmissionNo', null, () => students.nextAdmissionNo())

  // Fees
  handleAuthed('fees:getPlan', studentIdSchema, (i) => fees.getFeePlan(i.studentId))
  handleAuthed('fees:savePlan', feePlanSaveSchema, (i) => fees.saveFeePlan(i.studentId, i.input))
  handleAuthed('fees:deletePlan', studentIdSchema, (i) => fees.deleteFeePlan(i.studentId))
  handleAuthed('fees:summaries', null, () => fees.listFeeSummaries())

  // Settings (institute profile)
  handleAuthed('settings:getProfile', null, () => settings.getInstituteProfile())
  handleAuthed('settings:updateProfile', instituteProfileSchema, (i) => settings.updateInstituteProfile(i))

  // Payments
  handleAuthed('payments:record', paymentInputSchema, (i) => payments.recordPayment(i, auth.currentUser()?.id ?? 1))
  handleAuthed('payments:list', paymentFilterSchema, (i) => payments.listPayments(i))
  handleAuthed('payments:get', paymentIdSchema, (i) => payments.getPayment(i.paymentId))
  handleAuthed('payments:cancel', cancelPaymentSchema, (i) => payments.cancelPayment(i.id, i.reason))

  // Receipts
  handleAuthed('receipts:exportPdf', paymentIdSchema, (i) => receipts.exportPdf(i.paymentId))
  handleAuthed('receipts:print', paymentIdSchema, (i) => receipts.printReceipt(i.paymentId))

  // Dashboard & due monitoring
  handleAuthed('dashboard:get', null, () => dashboard.getDashboard())
  handleAuthed('dues:overdue', null, () => dashboard.listOverdue())
  handleAuthed('dues:upcoming', upcomingSchema, (i) => dashboard.listUpcoming(i.days))

  // Post-dated cheques
  handleAuthed('pdc:list', pdcFilterSchema, (i) => pdc.listPdcs(i))
  handleAuthed('pdc:create', pdcInputSchema, (i) => pdc.createPdc(i))
  handleAuthed('pdc:setStatus', pdcStatusSchema, (i) => pdc.setPdcStatus(i.id, i.status))
  handleAuthed('pdc:remove', idSchema, (i) => pdc.deletePdc(i.id))
  handleAuthed('pdc:due', pdcDueSchema, (i) => pdc.listPdcDue(i.days))

  // Expense categories
  handleAuthed('expenseCategories:list', null, () => expenses.listCategories())
  handleAuthed('expenseCategories:create', expenseCategoryInputSchema, (i) => expenses.createCategory(i.name))
  handleAuthed('expenseCategories:update', expenseCategoryUpdateSchema, (i) => expenses.updateCategory(i.id, i.input.name))
  handleAuthed('expenseCategories:remove', idSchema, (i) => expenses.deleteCategory(i.id))

  // Vendors
  handleAuthed('vendors:list', null, () => expenses.listVendors())
  handleAuthed('vendors:create', vendorInputSchema, (i) => expenses.createVendor(i))
  handleAuthed('vendors:update', vendorUpdateSchema, (i) => expenses.updateVendor(i.id, i.input))
  handleAuthed('vendors:remove', idSchema, (i) => expenses.deleteVendor(i.id))

  // Expenses
  handleAuthed('expenses:list', expenseFilterSchema, (i) => expenses.listExpenses(i))
  handleAuthed('expenses:create', expenseInputSchema, (i) => expenses.createExpense(i, auth.currentUser()?.id ?? 1))
  handleAuthed('expenses:update', expenseUpdateSchema, (i) => expenses.updateExpense(i.id, i.input))
  handleAuthed('expenses:remove', idSchema, (i) => expenses.deleteExpense(i.id))
  handleAuthed('expenses:summary', null, () => expenses.getExpenseSummary())
  handleAuthed('expenses:vendorLimitInfo', vendorLimitInfoSchema, (i) =>
    expenses.vendorLimitInfo(i.accountId, i.vendorId, i.date, i.excludeId)
  )

  // Reports
  handleAuthed('reports:get', reportRequestSchema, (i) => reports.getReport(i.type, { from: i.from, to: i.to }))
  handleAuthed('reports:exportPdf', reportRequestSchema, (i) => reports.exportReportPdf(i.type, { from: i.from, to: i.to }))
  handleAuthed('reports:exportExcel', reportRequestSchema, (i) => reports.exportReportExcel(i.type, { from: i.from, to: i.to }))

  // Backups
  handleAuthed('backups:list', null, () => backup.listBackups())
  handleAuthed('backups:create', null, () => backup.createBackup('manual'))
  handleAuthed('backups:remove', backupNameSchema, (i) => backup.deleteBackup(i.name))
  handleAuthed('backups:restore', backupNameSchema, (i) => backup.restoreBackup(i.name))
  handleAuthed('backups:getAuto', null, () => backup.getAutoBackup())
  handleAuthed('backups:setAuto', autoBackupSchema, (i) => backup.setAutoBackup(i.enabled))

  // Updates
  handleAuthed('update:check', null, () => updater.checkForUpdate())
  handleAuthed('update:install', null, () => updater.downloadAndInstall())

  // Bulk import (binary xlsx payloads, so no Zod schema)
  handleAuthed('bulk:studentTemplate', null, () => importer.generateStudentTemplate())
  handleAuthed('bulk:importStudents', null, (raw) => importer.importStudents(Buffer.from(raw as Uint8Array)))
  handleAuthed('bulk:feeTemplate', null, () => importer.generateFeeTemplate())
  handleAuthed('bulk:importFees', null, (raw) => importer.importFees(Buffer.from(raw as Uint8Array)))

  // Demo / sample data
  handleAuthed('demo:seed', null, () => demo.seedDemoData())
  handleAuthed('demo:clear', null, () => demo.removeSampleData())
}
