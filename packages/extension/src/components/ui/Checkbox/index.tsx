import React from 'react'

import styles from './styles.module.css'

interface CheckboxProps extends Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  'type'
> {
  /** Without a visible label, pass `aria-label` */
  label?: string | React.ReactNode
}

export const Checkbox = ({ label, ...props }: CheckboxProps) => {
  return (
    <label className={styles.labelContainer}>
      <div className={styles.checkboxContainer}>
        <input {...props} type='checkbox' className={styles.checkbox} />
        <span className={styles.checkmark} />
      </div>
      {label && typeof label === 'string' ? <span>{label}</span> : label}
    </label>
  )
}
