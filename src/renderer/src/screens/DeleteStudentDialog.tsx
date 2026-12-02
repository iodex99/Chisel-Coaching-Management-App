import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle } from 'lucide-react'
import { api, errMessage } from '../lib/api'
import { fmtMoney } from '../lib/format'
import { Modal } from '../components/Modal'

/** Warning shown before a student is deleted: lists exactly what will be
 *  removed and asks the user to confirm it cannot be undone. */
export function DeleteStudentDialog({
  studentId,
  open,
  onClose,
  onDeleted
}: {
  studentId: number
  open: boolean
  onClose: () => void
  onDeleted: () => void
}): JSX.Element {
  const { data: p, error: loadError } = useQuery({
    queryKey: ['student-delete-preview', studentId],
    queryFn: () => api.students.deletePreview({ id: studentId }),
    enabled: open,
    gcTime: 0
  })
  const [understood, setUnderstood] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  function close(): void {
    setUnderstood(false)
    setError('')
    onClose()
  }

  async function confirm(): Promise<void> {
    setBusy(true)
    setError('')
    try {
      await api.students.remove({ id: studentId })
      setUnderstood(false)
      onDeleted()
    } catch (e) {
      setError(errMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const items: string[] = []
  if (p) {
    if (p.payments > 0) {
      items.push(
        `${p.activePayments} recorded payment${p.activePayments === 1 ? '' : 's'} totalling ${fmtMoney(p.activePaymentsTotal)}` +
          (p.cancelledPayments ? ` (plus ${p.cancelledPayments} cancelled)` : '') +
          ' and their receipts'
      )
    }
    if (p.hasFeePlan) items.push('the fee plan and all its installments')
    if (p.cheques > 0) items.push(`${p.cheques} post-dated cheque${p.cheques === 1 ? '' : 's'}`)
    if (p.guardians > 0) items.push(`${p.guardians} guardian contact${p.guardians === 1 ? '' : 's'}`)
    items.push('the student’s profile')
  }

  return (
    <Modal open={open} onClose={close} title="Delete student?">
      <div className="space-y-4 text-sm">
        {loadError && <p className="text-accent-600">{errMessage(loadError)}</p>}
        {!p && !loadError && <p className="text-slate-400">Checking what will be deleted…</p>}
        {p && (
          <>
            <div className="flex gap-3 rounded-md bg-red-50 p-3 text-red-800">
              <AlertTriangle size={20} className="mt-0.5 shrink-0" />
              <div>
                <p className="font-semibold">
                  This permanently deletes {p.studentName} ({p.admissionNo}) and everything recorded for them:
                </p>
                <ul className="mt-2 list-disc space-y-0.5 pl-5">
                  {items.map((t) => (
                    <li key={t}>{t}</li>
                  ))}
                </ul>
              </div>
            </div>
            {p.activePayments > 0 && (
              <p className="text-slate-600">
                These payments will no longer appear in collections, reports, dues or account balances. Receipt numbers
                are not reused.
              </p>
            )}
            <p className="text-slate-500">A backup is saved automatically just before deleting.</p>
            <label className="flex items-center gap-2 text-slate-700">
              <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
              I understand this cannot be undone
            </label>
          </>
        )}
        {error && <p className="text-accent-600">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-outline" onClick={close} disabled={busy}>
            Keep student
          </button>
          <button
            type="button"
            className="btn-primary bg-red-600 hover:bg-red-700"
            onClick={() => void confirm()}
            disabled={!p || !understood || busy}
          >
            {busy ? 'Deleting…' : 'Delete permanently'}
          </button>
        </div>
      </div>
    </Modal>
  )
}
