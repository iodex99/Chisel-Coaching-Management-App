import type {
  AuthState,
  SetupInput,
  LoginInput,
  LegacyUnlockInput,
  LoginResult,
  SignInResult,
  RestoreDamagedInput,
  EnrollStart,
  ConfirmEnrollInput,
  TwoFactorAuthenticator,
  TwoFactorStatus,
  Account,
  AccountInput,
  Batch,
  BatchSummary,
  BatchInput,
  StudentListItem,
  StudentDetail,
  StudentInput,
  StudentFilter,
  StudentDeletePreview,
  FeePlanView,
  FeePlanInput,
  StudentFeeSummary,
  InstituteProfile,
  PaymentInput,
  PaymentRecord,
  PaymentListItem,
  PaymentFilter,
  DashboardData,
  DueItem,
  ExpenseCategory,
  Vendor,
  ExpenseInput,
  ExpenseRecord,
  ExpenseFilter,
  ExpenseSummary,
  VendorLimitInfo,
  ReportType,
  ReportResult,
  BackupInfo,
  UpdateInfo,
  UpdateStatus,
  ImportResult,
  School,
  SchoolSummary,
  SchoolInput,
  PostDatedCheque,
  PdcInput,
  PdcFilter,
  PdcStatus
} from './types'

/**
 * The typed surface exposed to the renderer as `window.api`.
 *
 * This interface is the single contract between the renderer and the main
 * process. It is implemented in the preload (`src/preload/index.ts`) and
 * backed by `ipcMain.handle` routes in the main process. It grows one domain
 * at a time as features land.
 */
export interface ChiselApi {
  app: {
    getVersion(): Promise<string>
    getPlatform(): NodeJS.Platform
    /** Absolute path of the portable data folder. */
    getDataDir(): Promise<string>
    /** Open the data folder in the OS file explorer. */
    openDataDir(): Promise<string>
    /** Pick a data folder copied from another computer and import it (pre-login). */
    importData(): Promise<{ imported: boolean; message: string }>
  }
  auth: {
    getState(): Promise<AuthState>
    /** First run: a fresh authenticator secret + QR to scan (no account yet). */
    beginSetup(): Promise<EnrollStart>
    /** First run: verify the code from the scanned app and create the data. */
    setup(input: SetupInput): Promise<LoginResult>
    /** Sign in with an authenticator code or a recovery code. */
    login(input: LoginInput): Promise<SignInResult>
    /** One-time unlock of data from a password-based version. */
    unlockLegacy(input: LegacyUnlockInput): Promise<SignInResult>
    /** Replace a damaged data file with the backup a sign-in offered. */
    restoreDamaged(input: RestoreDamagedInput): Promise<void>
    logout(): Promise<void>
    /** Re-authentication gate for sensitive actions: true if the code is valid. */
    verifyCode(input: { code: string }): Promise<boolean>
  }
  twoFactor: {
    /** Begin enrolling a new authenticator app — returns the secret + QR. */
    beginEnroll(input: { label?: string }): Promise<EnrollStart>
    /** Confirm enrollment by verifying a code from the authenticator. */
    confirmEnroll(input: ConfirmEnrollInput): Promise<TwoFactorAuthenticator>
    /** Generate (and replace) the set of one-time recovery codes. */
    generateRecoveryCodes(): Promise<string[]>
    status(): Promise<TwoFactorStatus>
    removeAuthenticator(input: { id: number }): Promise<void>
  }
  accounts: {
    list(): Promise<Account[]>
    create(input: AccountInput): Promise<Account>
    update(input: { id: number; input: AccountInput }): Promise<Account>
    remove(input: { id: number }): Promise<void>
  }
  batches: {
    list(): Promise<BatchSummary[]>
    create(input: BatchInput): Promise<Batch>
    update(input: { id: number; input: BatchInput }): Promise<Batch>
    remove(input: { id: number }): Promise<void>
  }
  students: {
    list(filter: StudentFilter): Promise<StudentListItem[]>
    get(input: { id: number }): Promise<StudentDetail | undefined>
    create(input: StudentInput): Promise<StudentDetail>
    update(input: { id: number; input: StudentInput }): Promise<StudentDetail>
    /** Delete the student and everything that belongs to them. */
    remove(input: { id: number }): Promise<void>
    /** What `remove` will delete — for the warning shown first. */
    deletePreview(input: { id: number }): Promise<StudentDeletePreview>
    nextAdmissionNo(): Promise<string>
  }
  fees: {
    getPlan(input: { studentId: number }): Promise<FeePlanView | null>
    savePlan(input: { studentId: number; input: FeePlanInput }): Promise<FeePlanView>
    deletePlan(input: { studentId: number }): Promise<void>
    summaries(): Promise<StudentFeeSummary[]>
  }
  settings: {
    getProfile(): Promise<InstituteProfile>
    updateProfile(input: InstituteProfile): Promise<InstituteProfile>
  }
  payments: {
    record(input: PaymentInput): Promise<PaymentRecord>
    list(filter: PaymentFilter): Promise<PaymentListItem[]>
    get(input: { paymentId: number }): Promise<PaymentRecord | undefined>
    cancel(input: { id: number; reason?: string }): Promise<void>
  }
  receipts: {
    exportPdf(input: { paymentId: number }): Promise<string>
    print(input: { paymentId: number }): Promise<void>
  }
  dashboard: {
    get(): Promise<DashboardData>
  }
  dues: {
    overdue(): Promise<DueItem[]>
    upcoming(input: { days?: number }): Promise<DueItem[]>
  }
  expenseCategories: {
    list(): Promise<ExpenseCategory[]>
    create(input: { name: string }): Promise<ExpenseCategory>
    update(input: { id: number; input: { name: string } }): Promise<void>
    remove(input: { id: number }): Promise<void>
  }
  vendors: {
    list(): Promise<Vendor[]>
    create(input: { name: string; contact?: string; notes?: string }): Promise<Vendor>
    update(input: { id: number; input: { name: string; contact?: string; notes?: string } }): Promise<void>
    remove(input: { id: number }): Promise<void>
  }
  expenses: {
    list(filter: ExpenseFilter): Promise<ExpenseRecord[]>
    create(input: ExpenseInput): Promise<ExpenseRecord>
    update(input: { id: number; input: ExpenseInput }): Promise<ExpenseRecord>
    remove(input: { id: number }): Promise<void>
    summary(): Promise<ExpenseSummary>
    vendorLimitInfo(input: { accountId: number; vendorId: number; date: string; excludeId?: number }): Promise<VendorLimitInfo>
  }
  reports: {
    get(input: { type: ReportType; from?: string; to?: string }): Promise<ReportResult>
    exportPdf(input: { type: ReportType; from?: string; to?: string }): Promise<string>
    exportExcel(input: { type: ReportType; from?: string; to?: string }): Promise<string>
  }
  backups: {
    list(): Promise<BackupInfo[]>
    create(): Promise<BackupInfo>
    remove(input: { name: string }): Promise<void>
    restore(input: { name: string }): Promise<void>
    getAuto(): Promise<boolean>
    setAuto(input: { enabled: boolean }): Promise<void>
  }
  update: {
    check(): Promise<UpdateInfo>
    install(): Promise<void>
    /** Subscribe to install progress; returns an unsubscribe function. */
    onStatus(cb: (status: UpdateStatus) => void): () => void
  }
  bulk: {
    /** Generate + open the students import template (.xlsx). Returns its path. */
    studentTemplate(): Promise<string>
    importStudents(bytes: Uint8Array): Promise<ImportResult>
    feeTemplate(): Promise<string>
    importFees(bytes: Uint8Array): Promise<ImportResult>
  }
  demo: {
    /** Seed (or refresh with today's dates) a full set of realistic sample records. */
    seedSample(): Promise<{ added: boolean; message: string }>
    /** Remove all sample records (tagged "(Sample)"), leaving real data intact. */
    removeSample(): Promise<{ removed: boolean }>
  }
  schools: {
    list(): Promise<SchoolSummary[]>
    create(input: SchoolInput): Promise<School>
    update(input: { id: number; input: SchoolInput }): Promise<School>
    remove(input: { id: number }): Promise<void>
  }
  pdc: {
    list(filter?: PdcFilter): Promise<PostDatedCheque[]>
    create(input: PdcInput): Promise<PostDatedCheque>
    setStatus(input: { id: number; status: PdcStatus }): Promise<void>
    remove(input: { id: number }): Promise<void>
    due(input: { days: number }): Promise<PostDatedCheque[]>
  }
}
