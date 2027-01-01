import { Loader2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { useManifest } from '@/components/hooks/providers/useManifestProvider'
import { useBookmarkExport } from '@/components/hooks/useBookmarkExport'
import { useBookmarks } from '@/components/hooks/useBookmarks'
import { deleteAccount } from '@/lib/deleteAccount'

import Button from '@/components/ui/Button'
import { Checkbox } from '@/components/ui/Checkbox'
import { Dialog } from '@/components/ui/Dialog'
import ErrorMessage from '@/components/ui/ErrorMessage'
import PasswordInput from '@/components/ui/PasswordInput'
import Text from '@/components/ui/Text'

import styles from './styles.module.css'

type DeleteAccountModalProps = {
  open: boolean
  onClose: () => void
}

/** Its own component, so closing the dialog forgets what was typed */
function DeleteAccountForm({
  isDeleting,
  setIsDeleting
}: {
  isDeleting: boolean
  setIsDeleting: (isDeleting: boolean) => void
}) {
  const { manifest } = useManifest()
  const { bookmarks } = useBookmarks()
  const { handleExport, isExporting } = useBookmarkExport()
  const [password, setPassword] = useState('')
  const [isUnderstood, setIsUnderstood] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Disabling the field drops the focus: put it back after a failure
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (!error || isDeleting) return
    const field = formRef.current?.elements.namedItem('password')
    if (field instanceof HTMLElement) field.focus()
  }, [error, isDeleting])

  const canDelete = !!password && isUnderstood && !isDeleting

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canDelete) return
    setError(null)
    setIsDeleting(true)
    try {
      // Show the progress first: deriving the keys blocks the page
      await new Promise((resolve) => setTimeout(resolve, 50))
      // The sign-in screen replaces this page after that, and says what happened
      await deleteAccount(password)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setIsDeleting(false)
    }
  }

  return (
    <form
      ref={formRef}
      onSubmit={handleSubmit}
      className={styles.form}
      noValidate
    >
      <Text size='2'>
        This deletes your account and your vault from the server. It cannot be
        undone, and nobody can recover the vault.
      </Text>
      <Text size='2' color='light'>
        Your other devices are signed out and their copy is removed the next
        time they contact the server. Until then, as long as the browser stays
        open, a copy can still be opened there.
      </Text>

      {/* Auto-locked while this was open */}
      {!manifest && (
        <Text size='2' color='light'>
          The vault is locked. Unlock it first if you want to export your
          bookmarks.
        </Text>
      )}
      {bookmarks.length > 0 && (
        <div className={styles.export}>
          <Text size='2' color='light'>
            Export your bookmarks first if you want to keep them. The file has
            their titles, addresses, dates and collections. It leaves out the
            rest, such as notes, descriptions and tags. It is not encrypted.
          </Text>
          <div>
            <Button
              type='button'
              size='sm'
              variant='ghost'
              color='light'
              onClick={handleExport}
              disabled={isExporting || isDeleting}
            >
              Export bookmarks
            </Button>
          </div>
        </div>
      )}

      {error && <ErrorMessage message={error} />}
      <PasswordInput
        size='lg'
        name='password'
        placeholder='Password'
        aria-label='Password'
        autoComplete='current-password'
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        disabled={isDeleting}
      />
      <Text as='div' size='2'>
        <Checkbox
          checked={isUnderstood}
          onChange={(e) => setIsUnderstood(e.target.checked)}
          disabled={isDeleting}
          label='I understand that my vault will be lost'
        />
      </Text>
      <Button type='submit' disabled={!canDelete} className={styles.danger}>
        {isDeleting && <Loader2 className={styles.spinner} />}
        {isDeleting ? 'Deleting...' : 'Delete account'}
      </Button>
    </form>
  )
}

export function DeleteAccountModal({ open, onClose }: DeleteAccountModalProps) {
  const [isDeleting, setIsDeleting] = useState(false)

  return (
    <Dialog
      open={open}
      title='Delete account'
      width={440}
      // Stay until the result is known
      onClose={() => {
        if (!isDeleting) onClose()
      }}
    >
      <DeleteAccountForm
        isDeleting={isDeleting}
        setIsDeleting={setIsDeleting}
      />
    </Dialog>
  )
}
