import usePopupSize from '@/components/hooks/usePopupSize'

import Header from '@/components/parts/Header'

import styles from './AuthScreen.module.css'

/** Popup layout shared by the sign-in, registration and PIN screens */
export default function AuthScreen({
  children
}: {
  children: React.ReactNode
}) {
  usePopupSize('compact')

  return (
    <div className={styles.container}>
      <Header />
      <div className={styles.content}>{children}</div>
    </div>
  )
}
