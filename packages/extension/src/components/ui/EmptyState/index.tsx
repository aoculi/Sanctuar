import type { LucideIcon } from 'lucide-react'

import Text from '@/components/ui/Text'

import styles from './styles.module.css'

interface EmptyStateProps {
  icon: LucideIcon
  title: string
  description?: string
  /** Buttons for the next step */
  children?: React.ReactNode
}

export default function EmptyState({
  icon: Icon,
  title,
  description,
  children
}: EmptyStateProps) {
  return (
    <div className={styles.component}>
      <Icon size={28} strokeWidth={1.5} className={styles.icon} />
      <Text as='p' size='3' weight='medium' align='center'>
        {title}
      </Text>
      {description && (
        <Text as='p' size='2' color='light' align='center'>
          {description}
        </Text>
      )}
      {children && <div className={styles.actions}>{children}</div>}
    </div>
  )
}
