import { getPasswordStrength, PASSWORD_MIN_LENGTH } from '@/lib/registration'

import styles from './styles.module.css'

/** Hint under a new password. Point its field at `id` with aria-describedby */
export default function PasswordStrength({
  id,
  password,
  login = ''
}: {
  id: string
  password: string
  login?: string
}) {
  const strength = getPasswordStrength(password, login)

  return (
    <div id={id} className={styles.component} aria-live='polite'>
      {strength ? (
        <>
          <span className={styles.bar} aria-hidden='true'>
            {[1, 2, 3, 4].map((step) => (
              <span
                key={step}
                className={`${styles.step} ${
                  step <= strength.score ? styles.stepOn : ''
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
