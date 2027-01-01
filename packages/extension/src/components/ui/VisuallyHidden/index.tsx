import styles from './styles.module.css'

/** Text for screen readers only */
export default function VisuallyHidden({
  children,
  ...props
}: React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span className={styles.component} {...props}>
      {children}
    </span>
  )
}
