import {
  ExternalLink,
  HelpCircle,
  LogOut,
  Menu,
  Save,
  Search,
  Settings2,
  StarIcon,
  Tag as TagIcon
} from 'lucide-react'
import React, { useRef, useState } from 'react'

import { useAuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { useManifest } from '@/components/hooks/providers/useManifestProvider'
import { useNavigation } from '@/components/hooks/providers/useNavigationProvider'
import { useToast } from '@/components/hooks/providers/useToastProvider'
import { useLogout } from '@/components/hooks/useLogout'
import { describeFailure } from '@/lib/errors'
import { recoverFocus } from '@/lib/focus'
import { captureAllTabs, type BookmarkDraft } from '@/lib/pageCapture'
import {
  describeSaveTabsResult,
  describeSkippedTabs,
  planSaveTabs,
  type SaveTabsPlan
} from '@/lib/saveTabs'
import { openExtensionPage } from '@/lib/tabs'

import Button from '@/components/ui/Button'
import { Dialog } from '@/components/ui/Dialog'
import { DropdownMenu } from '@/components/ui/DropdownMenu'
import Logo from '@/components/ui/Logo'

import styles from './styles.module.css'

export default function Header({
  canShowMenu = true,
  rightContent,
  searchQuery,
  onSearchChange
}: {
  canShowMenu?: boolean
  rightContent?: React.ReactNode
  searchQuery?: string
  onSearchChange?: (query: string) => void
}) {
  const { navigate } = useNavigation()
  const toast = useToast()
  const { logOut, logoutDialog } = useLogout()
  const { isAuthenticated } = useAuthSession()
  const { manifest, save } = useManifest()

  // The tabs to save, and what the dialog says about them. Kept while the
  // dialog closes, so its text doesn't change on the way out.
  const [pending, setPending] = useState<{
    tabs: BookmarkDraft[]
    plan: SaveTabsPlan
  } | null>(null)
  const [isTabsDialogOpen, setIsTabsDialogOpen] = useState(false)
  const [isSavingTabs, setIsSavingTabs] = useState(false)

  const menuButtonRef = useRef<HTMLButtonElement>(null)
  const closeTabsDialog = () => {
    setIsTabsDialogOpen(false)
    // The menu item that opened it is gone
    recoverFocus(() => menuButtonRef.current)
  }

  // Step 1: count the tabs and ask for confirmation
  const handlePrepareSaveAllTabs = async () => {
    if (!manifest) {
      toast.error('Your bookmarks are not loaded yet. Please try again.')
      return
    }
    try {
      const tabs = await captureAllTabs()
      if (tabs.length === 0) {
        toast.info('No bookmarkable tabs found')
        return
      }
      const plan = planSaveTabs(manifest, tabs)
      if (!plan.manifest) {
        toast.info(describeSaveTabsResult(plan))
        return
      }
      setPending({ tabs, plan })
      setIsTabsDialogOpen(true)
    } catch (error) {
      console.error('Error reading open tabs:', error)
      toast.error('Failed to read open tabs')
    }
  }

  // Step 2: save them all at once, so either every tab is saved or none
  const handleSaveAllTabs = async () => {
    if (!manifest || !pending) return

    setIsSavingTabs(true)
    try {
      // Worked out again: the vault may have changed while the dialog was open
      const plan = planSaveTabs(manifest, pending.tabs)
      if (plan.manifest) await save(plan.manifest)
      toast.success(describeSaveTabsResult(plan))
    } catch (error) {
      console.error('Error saving all tabs:', error)
      toast.error(describeFailure('Failed to save tabs', error))
    } finally {
      setIsSavingTabs(false)
      closeTabsDialog()
    }
  }

  const tabCount = pending?.plan.savedCount ?? 0
  const skippedTabs = pending ? describeSkippedTabs(pending.plan) : ''

  return (
    <div className={styles.component}>
      <div className={styles.content}>
        <div className={styles.left}>
          <Logo />
        </div>

        {searchQuery !== undefined && onSearchChange && (
          <div className={styles.searchBarContainer}>
            <Search strokeWidth={1} size={16} />
            <input
              type='text'
              placeholder='Search bookmarks...'
              aria-label='Search bookmarks'
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              className={styles.searchInput}
            />
          </div>
        )}

        <div className={styles.right}>
          {rightContent}

          {isAuthenticated && (
            <Button
              variant='ghost'
              color='light'
              className={styles.libraryButton}
              title='Open all your bookmarks in a new tab'
              onClick={() => openExtensionPage('app')}
            >
              My bookmarks
              <ExternalLink strokeWidth={2} size={14} />
            </Button>
          )}

          {canShowMenu && (
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild ref={menuButtonRef}>
                <Button
                  asIcon={true}
                  variant='ghost'
                  color='light'
                  title='Menu'
                  aria-label='Menu'
                >
                  <Menu strokeWidth={2} size={18} />
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align='end' collisionPadding={8}>
                {isAuthenticated && (
                  <DropdownMenu.Item
                    onClick={() => navigate('/bookmark', { bookmark: 'blank' })}
                  >
                    <StarIcon strokeWidth={1} size={18} />
                    New blank bookmark
                  </DropdownMenu.Item>
                )}

                {isAuthenticated && (
                  <DropdownMenu.Item onClick={handlePrepareSaveAllTabs}>
                    <Save strokeWidth={1} size={18} /> Save all
                    open tabs…
                  </DropdownMenu.Item>
                )}

                {isAuthenticated && (
                  <DropdownMenu.Item onClick={() => openExtensionPage('tags')}>
                    <TagIcon strokeWidth={1} size={18} /> Tags
                  </DropdownMenu.Item>
                )}
                <DropdownMenu.Item
                  onClick={() => openExtensionPage('settings')}
                >
                  <Settings2 strokeWidth={1} size={18} /> Settings
                </DropdownMenu.Item>
                <DropdownMenu.Item onClick={() => openExtensionPage('help')}>
                  <HelpCircle strokeWidth={1} size={18} /> Help
                </DropdownMenu.Item>
                {isAuthenticated && <DropdownMenu.Separator />}
                {isAuthenticated && (
                  <DropdownMenu.Item onClick={logOut}>
                    <LogOut strokeWidth={1} size={18} /> Logout
                  </DropdownMenu.Item>
                )}
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          )}
        </div>
      </div>

      <Dialog
        title={`Save ${tabCount} open tab${tabCount === 1 ? '' : 's'}?`}
        description={`Each tab becomes a bookmark tagged "${pending?.plan.tagName}".${
          skippedTabs ? ` Skipping ${skippedTabs}.` : ''
        }`}
        open={isTabsDialogOpen}
        onClose={() => !isSavingTabs && closeTabsDialog()}
        width={340}
      >
        <div className={styles.dialogActions}>
          <Button
            variant='ghost'
            color='light'
            onClick={closeTabsDialog}
            disabled={isSavingTabs}
          >
            Cancel
          </Button>
          <Button onClick={handleSaveAllTabs} disabled={isSavingTabs}>
            {isSavingTabs ? 'Saving…' : 'Save tabs'}
          </Button>
        </div>
      </Dialog>
      {logoutDialog}
    </div>
  )
}
