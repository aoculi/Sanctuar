import type { UseMutationResult } from '@tanstack/react-query'
import { useState } from 'react'

import type { LoginResponse } from '@/api/auth-api'
import type { ApiError } from '@/lib/api'
import {
  validateRegistration,
  type RegistrationErrors
} from '@/lib/registration'
import { PASSWORD_CONSENT_REQUIRED, type SignInInput } from '@/lib/signIn'

export type AuthErrorType = 'general' | 'api-config' | 'network'

export type UseAuthFormOptions = {
  mode: 'login' | 'register'
  onSuccess: () => void
  mutation: UseMutationResult<LoginResponse, ApiError, SignInInput, unknown>
}

export type AuthErrorState = {
  message: string
  type: AuthErrorType
}

export function useAuthForm({ mode, onSuccess, mutation }: UseAuthFormOptions) {
  const [formData, setFormData] = useState({
    login: '',
    password: '',
    confirmPassword: ''
  })
  // Field errors appear on submit, then follow what the user types
  const [showFieldErrors, setShowFieldErrors] = useState(false)
  const [error, setError] = useState<AuthErrorState | null>(null)
  // The account still has to send its password once: ask before doing it
  const [needsConsent, setNeedsConsent] = useState(false)

  const fieldErrors: RegistrationErrors =
    mode === 'register' && showFieldErrors ? validateRegistration(formData) : {}

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (mutation.isPending) return
    setError(null)

    if (mode === 'register') {
      setShowFieldErrors(true)
      const errors = validateRegistration(formData)
      const firstInvalid = (
        ['login', 'password', 'confirmPassword'] as const
      ).find((name) => errors[name])
      if (firstInvalid) {
        const field = e.currentTarget.elements.namedItem(firstInvalid)
        if (field instanceof HTMLElement) field.focus()
        return
      }
    }

    if (!formData.login.trim() || !formData.password.trim()) {
      setError({ message: 'Please fill in all fields', type: 'general' })
      return
    }

    await send()
  }

  const handleConsent = async () => {
    if (mutation.isPending) return
    setError(null)
    await send({ allowPassword: true })
  }

  const cancelConsent = () => setNeedsConsent(false)

  const send = async (options: Pick<SignInInput, 'allowPassword'> = {}) => {
    try {
      await mutation.mutateAsync({
        login: formData.login.trim(),
        password: formData.password,
        ...options
      })

      onSuccess()
      setNeedsConsent(false)
    } catch (err: unknown) {
      const apiError = err as {
        status?: number
        message?: string
        details?: Record<string, unknown>
      }

      if ((apiError.details as unknown) === PASSWORD_CONSENT_REQUIRED) {
        setNeedsConsent(true)
        return
      }
      // Back to the form, which shows the error
      setNeedsConsent(false)

      // The api url is not set in the settings
      if (
        apiError.status === -1 &&
        typeof apiError.details === 'string' &&
        apiError.details === 'NETWORK_ERROR_CONFIGURE_API'
      ) {
        setError({
          message: apiError.message || 'API URL not configured',
          type: 'api-config'
        })
        return
      }

      // Network connection failed
      if (
        apiError.status === -1 &&
        typeof apiError.details === 'string' &&
        apiError.details === 'NETWORK_ERROR_FAILED'
      ) {
        setError({
          message: apiError.message || 'Network connection failed',
          type: 'network'
        })
        return
      }

      // The WMK upload failed
      if (apiError.details?.wmkUploadFailed) {
        setError({
          message: 'Could not initialize vault. Please try again.',
          type: 'general'
        })
        return
      }

      // Handle other errors
      const baseMessage = apiError.message || 'Operation failed'
      const details = apiError.details as Record<string, string[]> | undefined

      if (details && typeof details === 'object' && !details.wmkUploadFailed) {
        const lines: string[] = []
        for (const [field, messages] of Object.entries(details)) {
          if (Array.isArray(messages) && messages.length > 0) {
            lines.push(messages.join(', '))
          }
        }

        setError({
          message: lines.length > 0 ? lines.join('. ') : baseMessage,
          type: 'general'
        })
      } else {
        setError({ message: baseMessage, type: 'general' })
      }
    }
  }

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target
    setFormData((prev) => ({
      ...prev,
      [name]: value
    }))
  }

  // Registration stays clickable, so that submitting can say what is missing
  const disabled =
    mutation.isPending ||
    (mode === 'login' && (!formData.login.trim() || !formData.password.trim()))

  return {
    formData,
    fieldErrors,
    disabled,
    handleSubmit,
    handleChange,
    needsConsent,
    handleConsent,
    cancelConsent,
    error
  }
}
