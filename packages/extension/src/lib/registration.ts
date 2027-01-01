/**
 * Registration rules. The limits match the API
 * (packages/api/src/config/index.ts, `validation`).
 */
export const LOGIN_MIN_LENGTH = 3
export const LOGIN_MAX_LENGTH = 255
export const PASSWORD_MIN_LENGTH = 8
export const PASSWORD_MAX_LENGTH = 128

export type RegistrationInput = {
  login: string
  password: string
  confirmPassword: string
}

export type RegistrationErrors = Partial<
  Record<keyof RegistrationInput, string>
>

export function validateRegistration(
  input: RegistrationInput
): RegistrationErrors {
  const errors: RegistrationErrors = {}
  const login = input.login.trim()

  if (!login) {
    errors.login = 'Enter an email or username'
  } else if (login.length < LOGIN_MIN_LENGTH) {
    errors.login = `Use at least ${LOGIN_MIN_LENGTH} characters`
  } else if (login.length > LOGIN_MAX_LENGTH) {
    errors.login = `Use at most ${LOGIN_MAX_LENGTH} characters`
  }

  return { ...errors, ...validateNewPassword(input) }
}

export function validateNewPassword(
  input: Pick<RegistrationInput, 'password' | 'confirmPassword'>
): Pick<RegistrationErrors, 'password' | 'confirmPassword'> {
  const errors: RegistrationErrors = {}

  if (!input.password.trim()) {
    errors.password = 'Enter a password'
  } else if (input.password.length < PASSWORD_MIN_LENGTH) {
    errors.password = `Use at least ${PASSWORD_MIN_LENGTH} characters`
  } else if (input.password.length > PASSWORD_MAX_LENGTH) {
    errors.password = `Use at most ${PASSWORD_MAX_LENGTH} characters`
  }

  if (!errors.password) {
    if (!input.confirmPassword) {
      errors.confirmPassword = 'Type the password again'
    } else if (input.confirmPassword !== input.password) {
      errors.confirmPassword = "The passwords don't match"
    }
  }

  return errors
}

export type PasswordStrength = {
  /** 1 weak, 2 fair, 3 good, 4 strong */
  score: 1 | 2 | 3 | 4
  label: 'Weak' | 'Fair' | 'Good' | 'Strong'
}

const COMMON_PARTS =
  /(password|passwort|motdepasse|azerty|qwerty|qwertz|letmein|welcome|admin|iloveyou|sanctuar|abc|1234|0000|1111)/gi

const LABELS = ['Weak', 'Fair', 'Good', 'Strong'] as const

/**
 * Rough strength hint, for guidance only: it never blocks registration.
 * Length counts most, and repeated characters, common words and the user's own
 * login add next to nothing.
 */
export function getPasswordStrength(
  password: string,
  login = ''
): PasswordStrength | null {
  if (!password) return null

  let meaningful = password.replace(COMMON_PARTS, 'x')
  const loginName = login.trim().split('@')[0]
  if (loginName.length >= LOGIN_MIN_LENGTH) {
    meaningful = meaningful.toLowerCase().includes(loginName.toLowerCase())
      ? meaningful.toLowerCase().replaceAll(loginName.toLowerCase(), 'x')
      : meaningful
  }
  // "aaaaaa" is worth one character
  meaningful = meaningful.replace(/(.)\1+/g, '$1')

  let alphabet = 0
  if (/[a-z]/.test(meaningful)) alphabet += 26
  if (/[A-Z]/.test(meaningful)) alphabet += 26
  if (/\d/.test(meaningful)) alphabet += 10
  if (/[^a-zA-Z\d]/.test(meaningful)) alphabet += 30

  // Repeating the same few characters is worth less than the length suggests
  const unique = new Set(meaningful).size
  const length = Math.min(meaningful.length, unique * 2)
  const bits = length * Math.log2(Math.max(alphabet, 2))

  let score: PasswordStrength['score'] =
    bits < 45 ? 1 : bits < 65 ? 2 : bits < 90 ? 3 : 4
  if (password.length < PASSWORD_MIN_LENGTH) score = 1
  return { score, label: LABELS[score - 1] }
}
