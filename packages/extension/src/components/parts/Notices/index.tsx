import { TriangleAlert } from 'lucide-react'
import { ReactNode, useMemo } from 'react'

import { useManifest } from '@/components/hooks/providers/useManifestProvider'
import { getVaultFullness } from '@/lib/vaultSize'

import Text from '@/components/ui/Text'

import styles from './styles.module.css'

/** A message across the top of the page or popup */
export function Notice({ children }: { children: ReactNode }) {
  return (
    <div className={styles.component} role='alert'>
      <TriangleAlert size={16} className={styles.icon} />
      {/* Text cuts words anywhere by default */}
      <Text
        size='2'
        weight='regular'
        color='text'
        style={{ wordBreak: 'break-word' }}
      >
        {children}
      </Text>
    </div>
  )
}

/** Warns before saves start failing because the vault is over its limit */
export function VaultSizeNotice() {
  const { manifest } = useManifest()
  const fullness = useMemo(
    () => (manifest ? getVaultFullness(manifest) : null),
    [manifest]
  )
  if (fullness === null) return null

  return (
    <Notice>
      Your vault is {fullness}% full. At 100%, changes can no longer be saved:
      delete some bookmarks to make room.
    </Notice>
  )
}
