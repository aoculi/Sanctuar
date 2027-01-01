import { ChevronRight, LucideIcon } from 'lucide-react'
import { useState } from 'react'

import Text from '@/components/ui/Text'

import styles from './styles.module.css'

interface CollapsibleProps {
  icon: LucideIcon
  label: string | React.ReactNode
  count: number
  defaultOpen?: boolean
  onOpenChange?: (open: boolean) => void
  depth?: number
  children: React.ReactNode
  editable?: boolean
  onIconClick?: (e: React.MouseEvent) => void
  left?: React.ReactNode
  right?: React.ReactNode
}

export default function Collapsible({
  icon: Icon,
  label,
  count,
  defaultOpen = true,
  onOpenChange,
  depth = 0,
  children,
  editable = false,
  onIconClick,
  left,
  right
}: CollapsibleProps) {
  const [isOpen, setIsOpen] = useState(defaultOpen)

  const handleHeaderClick = () => {
    if (!editable) {
      setIsOpen(!isOpen)
      onOpenChange?.(!isOpen)
    }
  }

  const HeaderElement = editable ? 'div' : 'button'
  const headerProps = editable
    ? {}
    : {
        type: 'button' as const,
        onClick: handleHeaderClick,
        'aria-expanded': isOpen
      }

  return (
    <div className={styles.component}>
      <HeaderElement
        className={`${styles.header} ${!editable ? styles.headerClickable : ''}`}
        style={{ paddingLeft: `${depth * 20 + 12}px` }}
        {...headerProps}
      >
        <div className={styles.left}>
          {left && <div className={styles.before}>{left}</div>}
          <ChevronRight
            size={14}
            strokeWidth={2}
            className={`${styles.chevron} ${isOpen ? styles.chevronOpen : ''}`}
          />
          {onIconClick ? (
            <div
              role='button'
              tabIndex={0}
              className={styles.iconButton}
              onClick={onIconClick}
              onKeyDown={(e) => e.key === 'Enter' && onIconClick(e as unknown as React.MouseEvent)}
              title='Change icon'
            >
              <Icon size={16} strokeWidth={2} className={styles.icon} />
            </div>
          ) : (
            <Icon size={16} strokeWidth={2} className={styles.icon} />
          )}
          {typeof label === 'string' ? (
            <Text as='span' size='2' weight='medium'>
              {label}
            </Text>
          ) : (
            label
          )}

          <div className={styles.badge}>
            <Text as='span' size='2' weight='medium'>
              {count}
            </Text>
          </div>
        </div>
        <div className={styles.right}>{right}</div>
      </HeaderElement>

      <div
        className={`${styles.content} ${isOpen ? styles.contentOpen : ''}`}
        // Also keeps the keyboard out of what can't be seen
        inert={!isOpen}
      >
        <div className={styles.contentInner}>{children}</div>
      </div>
    </div>
  )
}
