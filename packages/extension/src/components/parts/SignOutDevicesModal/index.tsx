import { Loader2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import type { EndSessionsTarget } from '@/api/auth-api'
import { signOutDevices } from '@/lib/signOutDevices'

import Button from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import ErrorMessage from '@/components/ui/ErrorMessage'
import PasswordInput from '@/components/ui/PasswordInput'
import Text from '@/components/ui/Text'

import styles from './styles.module.css'

export type SignOutRequest = {
  target: EndSessionsTarget
  title: string
  description: string
  confirmLabel: string
}

type SignOutFormProps = {
  request: SignOutRequest
  isWorking: boolean
  setIsWorking: (isWorking: boolean) => void
  onDone: () => void
  onSettled: () => void
}

/** Its own component, so closing the dialog forgets what was typed */
function SignOutForm({
  request,
  isWorking,
  setIsWorking,
  onDone,
  onSettled
}: SignOutFormProps) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)

  // Disabling the field drops the focus: put it back after a failure
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (!error || isWorking) return
    const field = formRef.current?.elements.namedItem('password')
    if (field instanceof HTMLElement) field.focus()
  }, [error, isWorking])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!password || isWorking) return
    setError(null)
    setIsWorking(true)
    try {
      // Show the progress first: deriving the keys blocks the page
      await new Promise((resolve) => setTimeout(resolve, 50))
      await signOutDevices(password, request.target)
      onDone()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setIsWorking(false)
      onSettled()
    }
  }

  return (
    <form
      ref={formRef}
      onSubmit={handleSubmit}
      className={styles.form}
      noValidate
    >
      <Text size='2'>{request.description}</Text>
      {error && <ErrorMessage message={error} />}
      <PasswordInput
        size='lg'
        name='password'
        placeholder='Password'
        aria-label='Password'
        autoComplete='current-password'
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        disabled={isWorking}
        autoFocus
      />
      <Button type='submit' disabled={!password || isWorking}>
        {isWorking && <Loader2 className={styles.spinner} />}
        {isWorking ? 'Signing out...' : request.confirmLabel}
      </Button>
    </form>
  )
}

/** Asks for the password, then signs out the devices of `request` */
export function SignOutDevicesModal({
  request,
  onClose,
  onDone,
  onSettled
}: {
  /** null while closed */
  request: SignOutRequest | null
  onClose: () => void
  onDone: () => void
  /** Also after an error: the server may have done it before its answer got lost */
  onSettled: () => void
}) {
  const [isWorking, setIsWorking] = useState(false)

  return (
    <Dialog
      open={!!request}
      title={request?.title ?? ''}
      width={400}
      // Stay until the result is known
      onClose={() => {
        if (!isWorking) onClose()
      }}
    >
      {request && (
        <SignOutForm
          request={request}
          isWorking={isWorking}
          setIsWorking={setIsWorking}
          onDone={onDone}
          onSettled={onSettled}
        />
      )}
    </Dialog>
  )
}
