import { Loader2, Mail, TriangleAlert } from 'lucide-react'
import { useEffect, useId, useRef } from 'react'

import { useAuthForm } from '@/components/hooks/useAuthForm'
import { getPasswordStrength, PASSWORD_MIN_LENGTH } from '@/lib/registration'

import Button from '@/components/ui/Button'
import ErrorMessage from '@/components/ui/ErrorMessage'
import Input from '@/components/ui/Input'
import PasswordInput from '@/components/ui/PasswordInput'
import Text from '@/components/ui/Text'

import type { AuthPhase } from '@/components/hooks/queries/useQueryAuth'
import type { UseMutationResult } from '@tanstack/react-query'
import type { LoginResponse } from '@/api/auth-api'
import type { ApiError } from '@/lib/api'
import type { SignInInput } from '@/lib/signIn'

import styles from './AuthForm.module.css'

type AuthFormProps = {
  /** 'register' adds the password confirmation, strength and warning */
  mode: 'login' | 'register'
  title: string
  defaultButtonLabel: string
  linkText: string
  onLinkClick: () => void
  onSuccess: () => void
  mutation: UseMutationResult<LoginResponse, ApiError, SignInInput, unknown>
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

function PasswordStrength({
  id,
  password,
  login
}: {
  id: string
  password: string
  login: string
}) {
  const strength = getPasswordStrength(password, login)

  return (
    <div id={id} className={styles.strength} aria-live='polite'>
      {strength ? (
        <>
          <span className={styles.strengthBar} aria-hidden='true'>
            {[1, 2, 3, 4].map((step) => (
              <span
                key={step}
                className={`${styles.strengthStep} ${
                  step <= strength.score ? styles.strengthStepOn : ''
                }`}
              />
            ))}
          </span>
          <span>{strength.label} password</span>
        </>
      ) : (
        <span>
          At least {PASSWORD_MIN_LENGTH} characters. A few random words work
          well.
        </span>
      )}
    </div>
  )
}

/**
 * Asks before sending the password of an account made before login keys.
 * A dishonest server could ask for any account, so this must stay a choice.
 */
function PasswordConsent({
  isPending,
  buttonLabel,
  onAccept,
  onBack
}: {
  isPending: boolean
  buttonLabel: string
  onAccept: () => void
  onBack: () => void
}) {
  // Not on the button: pressing Enter twice in the form must not accept
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => ref.current?.focus(), [])

  return (
    <div
      ref={ref}
      tabIndex={-1}
      role='group'
      aria-label='Update your account'
      className={`${styles.component} ${styles.consent}`}
    >
      <Text as='h1' size='3'>
        Update your account
      </Text>

      <Text as='p' size='2'>
        Until now, signing in sent your password to the server. Sanctuar can now
        sign in without it. To switch, it has to send your password one last
        time.
      </Text>
      <Text as='p' size='2' color='light'>
        Your password and bookmarks stay the same. Your other devices need this
        version of Sanctuar to sign in again.
      </Text>
      <div className={styles.warning}>
        <TriangleAlert size={14} className={styles.warningIcon} />
        <span>
          Did you already update this account, or create it with this version?
          Then go back: the server should not ask for your password.
        </span>
      </div>

      <div className={styles.form}>
        <Button type='button' onClick={onAccept} disabled={isPending}>
          {isPending && <Loader2 className={styles.spinner} />}
          {buttonLabel}
        </Button>
        <Button
          type='button'
          variant='ghost'
          color='light'
          onClick={onBack}
          disabled={isPending}
        >
          Back
        </Button>
      </div>
    </div>
  )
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
  const {
    formData,
    fieldErrors,
    disabled,
    handleSubmit,
    handleChange,
    needsConsent,
    handleConsent,
    cancelConsent,
    error
  } = useAuthForm({ mode, onSuccess, mutation })

  // Disabling the fields during the request drops the focus: after a failure,
  // put it back where the user most likely has something to correct
  const formRef = useRef<HTMLFormElement>(null)
  const { isPending } = mutation
  useEffect(() => {
    if (!error || isPending || document.activeElement !== document.body) return
    const field = formRef.current?.elements.namedItem('password')
    if (field instanceof HTMLElement) field.focus()
  }, [error, isPending])

  if (needsConsent) {
    return (
      <PasswordConsent
        isPending={isPending}
        buttonLabel={getButtonLabel(phase, 'Send password and sign in')}
        onAccept={handleConsent}
        onBack={cancelConsent}
      />
    )
  }

  return (
    <div className={`${styles.component} ${isRegister ? styles.register : ''}`}>
      <Text as='h1' size='3'>
        {title}
      </Text>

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
          autoFocus={!formData.login}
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
          // Back from the consent step, with the login already filled in
          autoFocus={!!formData.login}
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
