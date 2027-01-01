import { Eye, EyeOff, KeyRound } from 'lucide-react'
import { useState } from 'react'

import Input from '@/components/ui/Input'

import styles from './styles.module.css'

type PasswordInputProps = Omit<
  React.ComponentProps<typeof Input>,
  'type' | 'children'
>

/** Password field with a button to show or hide what was typed */
export default function PasswordInput({
  className,
  ...props
}: PasswordInputProps) {
  const [isVisible, setIsVisible] = useState(false)
  const Icon = isVisible ? EyeOff : Eye

  return (
    <div className={styles.component}>
      <Input
        {...props}
        type={isVisible ? 'text' : 'password'}
        className={`${styles.input} ${className || ''}`}
        autoCapitalize='none'
        autoCorrect='off'
        spellCheck={false}
      >
        <KeyRound size={16} />
      </Input>
      <button
        type='button'
        className={styles.toggle}
        onClick={() => setIsVisible((visible) => !visible)}
        disabled={props.disabled}
        aria-label={isVisible ? 'Hide password' : 'Show password'}
        title={isVisible ? 'Hide password' : 'Show password'}
      >
        <Icon size={16} />
      </button>
    </div>
  )
}
