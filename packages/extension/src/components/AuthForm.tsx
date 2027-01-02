import { Loader2, Mail, TriangleAlert } from 'lucide-react'
import { useEffect, useId, useRef } from 'react'

import { useToast } from '@/components/hooks/providers/useToastProvider'
import { useAuthForm } from '@/components/hooks/useAuthForm'
import { ACCOUNT_CREATED } from '@/lib/signIn'

import SignOutNotice from '@/components/parts/SignOutNotice'
import Button from '@/components/ui/Button'
import ErrorMessage from '@/components/ui/ErrorMessage'
import Input from '@/components/ui/Input'
import PasswordInput from '@/components/ui/PasswordInput'
import PasswordStrength from '@/components/ui/PasswordStrength'
import Text from '@/components/ui/Text'

import type { AuthPhase } from '@/components/hooks/queries/useQueryAuth'
import type { UseMutationResult } from '@tanstack/react-query'
import type { LoginResponse } from '@/api/auth-api'
import type { ApiError } from '@/lib/api'
import type { Credentials } from '@/lib/signIn'

import styles from './AuthForm.module.css'

type AuthFormProps = {
  /** 'register' adds the password confirmation, strength and warning */
  mode: 'login' | 'register'
  title: string
  defaultButtonLabel: string
  linkText: string
  /** Shows the other form */
  onLinkClick: () => void
  onSuccess: () => void
  mutation: UseMutationResult<LoginResponse, ApiError, Credentials, unknown>
  phase: AuthPhase
}

function getButtonLabel(phase: AuthPhase, defaultLabel: string): string {
  switch (phase) {
    case 'authenticating':
      return 'Authenticating...'
    case 'fetching':
      return 'Fetching vault...'
    case 'unlocking':
      return 'Unlocking...'
    case 'decrypting':
      return 'Decrypting vault...'
    default:
      return defaultLabel
  }
}

/**
 * Sign-in and registration form. It has no screen around it, so the popup and
 * the library page can both use it.
 */
export default function AuthForm({
  mode,
  title,
  defaultButtonLabel,
  linkText,
  onLinkClick,
  onSuccess,
  mutation,
  phase
}: AuthFormProps) {
  const isRegister = mode === 'register'
  const strengthId = useId()
  const toast = useToast()
  const { formData, fieldErrors, disabled, handleSubmit, handleChange, error } =
    useAuthForm({
      mode,
      onSuccess,
      // The message first: changing screens only keeps those just shown. It stays
      // until the next sign-in, or until LockMessage closes
      onAccountCreated: (message) => {
        toast.info(message, { duration: null, group: ACCOUNT_CREATED })
        onLinkClick()
      },
      mutation
    })

  // Disabling the fields during the request drops the focus: after a failure,
  // put it back where the user most likely has something to correct
  const formRef = useRef<HTMLFormElement>(null)
  const { isPending } = mutation
  useEffect(() => {
    if (!error || isPending || document.activeElement !== document.body) return
    const field = formRef.current?.elements.namedItem('password')
    if (field instanceof HTMLElement) field.focus()
  }, [error, isPending])

  return (
    <div className={`${styles.component} ${isRegister ? styles.register : ''}`}>
      <Text as='h1' size='3'>
        {title}
      </Text>

      {!isRegister && <SignOutNotice />}
      {error && <ErrorMessage message={error.message} type={error.type} />}

      {/* noValidate: the messages come from the form itself */}
      <form
        ref={formRef}
        onSubmit={handleSubmit}
        className={styles.form}
        noValidate
      >
        <Input
          size='lg'
          placeholder='Email or username'
          aria-label='Email or username'
          name='login'
          autoComplete='username'
          autoCapitalize='none'
          autoCorrect='off'
          spellCheck={false}
          value={formData.login}
          onChange={handleChange}
          disabled={mutation.isPending}
          error={fieldErrors.login}
          autoFocus
        >
          <Mail size={16} />
        </Input>

        <PasswordInput
          size='lg'
          placeholder='Password'
          aria-label='Password'
          name='password'
          autoComplete={isRegister ? 'new-password' : 'current-password'}
          value={formData.password}
          onChange={handleChange}
          disabled={mutation.isPending}
          error={fieldErrors.password}
          aria-describedby={isRegister ? strengthId : undefined}
        />

        {isRegister && (
          <>
            <PasswordStrength
              id={strengthId}
              password={formData.password}
              login={formData.login}
            />
            <PasswordInput
              size='lg'
              placeholder='Confirm password'
              aria-label='Confirm password'
              name='confirmPassword'
              autoComplete='new-password'
              value={formData.confirmPassword}
              onChange={handleChange}
              disabled={mutation.isPending}
              error={fieldErrors.confirmPassword}
            />
            <div className={styles.warning}>
              <TriangleAlert size={14} className={styles.warningIcon} />
              <span>
                Your password encrypts your bookmarks, so nobody can reset or
                recover it. If you lose it, your bookmarks are lost. Keep it in
                a password manager.
              </span>
            </div>
          </>
        )}

        <Button type='submit' disabled={disabled} className={styles.submit}>
          {mutation.isPending && <Loader2 className={styles.spinner} />}
          {getButtonLabel(phase, defaultButtonLabel)}
        </Button>
      </form>

      <div className={styles.authLink}>
        <Button
          type='button'
          variant='ghost'
          onClick={onLinkClick}
          color='light'
          disabled={mutation.isPending}
        >
          {linkText}
        </Button>
      </div>
    </div>
  )
}
