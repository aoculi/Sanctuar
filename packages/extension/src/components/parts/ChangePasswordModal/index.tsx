import { useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'

import { useSettings } from '@/components/hooks/providers/useSettingsProvider'
import { useCloseGuard } from '@/components/hooks/useCloseGuard'
import { useToast } from '@/components/hooks/providers/useToastProvider'
import { changePassword } from '@/lib/changePassword'
import { validateNewPassword } from '@/lib/registration'

import { ACTIVE_SESSIONS_KEY } from '@/components/parts/ActiveSessions'
import Button from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import ErrorMessage from '@/components/ui/ErrorMessage'
import PasswordInput from '@/components/ui/PasswordInput'
import PasswordStrength from '@/components/ui/PasswordStrength'

import styles from './styles.module.css'

type ChangePasswordModalProps = {
  open: boolean
  onClose: () => void
}

/** Its own component, so closing the dialog forgets what was typed */
function ChangePasswordForm({ onDone }: { onDone: () => void }) {
  const toast = useToast()
  const { updateSettings } = useSettings()
  const queryClient = useQueryClient()
  const strengthId = useId()
  const [fields, setFields] = useState({
    currentPassword: '',
    password: '',
    confirmPassword: ''
  })
  const [showFieldErrors, setShowFieldErrors] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [isSaving, setIsSaving] = useState(false)
  const leave = useCloseGuard({
    hasChanges: Object.values(fields).some(Boolean),
    isSaving,
    // Until it is known which password is the right one
    mustWait: true
  })

  const errors = {
    currentPassword: fields.currentPassword
      ? undefined
      : 'Enter your current password',
    ...validateNewPassword(fields)
  }
  const shownErrors: Partial<typeof errors> = showFieldErrors ? errors : {}

  // Disabling the fields drops the focus: put it back after a failure
  const formRef = useRef<HTMLFormElement>(null)
  const focusField = (name: string) => {
    const field = formRef.current?.elements.namedItem(name)
    if (field instanceof HTMLElement) field.focus()
  }
  useEffect(() => {
    if (error && !isSaving) focusField('currentPassword')
  }, [error, isSaving])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (isSaving) return
    setError(null)
    setShowFieldErrors(true)
    const firstInvalid = (
      ['currentPassword', 'password', 'confirmPassword'] as const
    ).find((name) => errors[name])
    if (firstInvalid) {
      focusField(firstInvalid)
      return
    }

    setIsSaving(true)
    try {
      // Show the progress first: deriving the keys blocks the page
      await new Promise((resolve) => setTimeout(resolve, 50))
      const { isKeyChanged, isPinRemoved } = await changePassword(
        fields.currentPassword,
        fields.password
      )
      // The PIN toggle of the settings follows
      if (isPinRemoved) await updateSettings({ useCodePin: false })
      toast.success(
        'Password changed. Sign in again on your other devices.' +
          (isPinRemoved ? ' Your PIN was removed: set a new one here.' : '') +
          (isKeyChanged
            ? ''
            : ' The key of your vault stays the same: someone who already had it can still use it.')
      )
      // The change ended all sessions but this one
      void queryClient.invalidateQueries({ queryKey: ACTIVE_SESSIONS_KEY })
      onDone()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setIsSaving(false)
    }
  }

  const fieldProps = (name: keyof typeof fields, label: string) => ({
    size: 'lg' as const,
    name,
    placeholder: label,
    'aria-label': label,
    value: fields[name],
    onChange: (e: React.ChangeEvent<HTMLInputElement>) =>
      setFields((current) => ({ ...current, [name]: e.target.value })),
    disabled: isSaving,
    error: shownErrors[name]
  })

  return (
    <form
      ref={formRef}
      onSubmit={handleSubmit}
      className={styles.form}
      noValidate
    >
      {error && <ErrorMessage message={error} />}
      <PasswordInput
        {...fieldProps('currentPassword', 'Current password')}
        autoComplete='current-password'
        autoFocus
      />
      <PasswordInput
        {...fieldProps('password', 'New password')}
        autoComplete='new-password'
        aria-describedby={strengthId}
      />
      <PasswordStrength id={strengthId} password={fields.password} />
      <PasswordInput
        {...fieldProps('confirmPassword', 'Confirm new password')}
        autoComplete='new-password'
      />
      <div className={styles.actions}>
        <Button
          type='button'
          variant='ghost'
          color='light'
          onClick={() => leave(onDone)}
          disabled={isSaving}
        >
          Cancel
        </Button>
        <Button type='submit' disabled={isSaving}>
          {isSaving && <Loader2 className={styles.spinner} />}
          {isSaving ? 'Changing...' : 'Change password'}
        </Button>
      </div>
    </form>
  )
}

export function ChangePasswordModal({
  open,
  onClose
}: ChangePasswordModalProps) {
  return (
    <Dialog open={open} title='Change password' width={400} onClose={onClose}>
      <ChangePasswordForm onDone={onClose} />
    </Dialog>
  )
}
