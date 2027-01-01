import { CheckCircle, Loader2, TriangleAlert, XCircle } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { useAuthSession } from '@/components/hooks/providers/useAuthSessionProvider'
import { useNavigation } from '@/components/hooks/providers/useNavigationProvider'
import { useSettings } from '@/components/hooks/providers/useSettingsProvider'
import { useToast } from '@/components/hooks/providers/useToastProvider'
import { useUnlockState } from '@/components/hooks/providers/useUnlockStateProvider'
import { useBookmarkExport } from '@/components/hooks/useBookmarkExport'
import { useBookmarkImport } from '@/components/hooks/useBookmarkImport'
import { useBookmarks } from '@/components/hooks/useBookmarks'
import { EXPORT_CONTENTS } from '@/lib/bookmarkExport'
import { STORAGE_KEYS } from '@/lib/constants'
import { removePin, setupPin, verifyPin } from '@/lib/pin'
import {
  getApiUrl,
  getPinStore,
  getStorageItem,
  setApiUrl
} from '@/lib/storage'
import type { KeystoreData } from '@/lib/unlock'
import { isInsecureApiUrl } from '@/lib/validation'

import { ActiveSessions } from '@/components/parts/ActiveSessions'
import { ChangePasswordModal } from '@/components/parts/ChangePasswordModal'
import { DeleteAccountModal } from '@/components/parts/DeleteAccountModal'
import { PinSetupModal } from '@/components/parts/pin/PinSetupModal'
import { PinVerifyModal } from '@/components/parts/pin/PinVerifyModal'
import { VaultHistory } from '@/components/parts/VaultHistory'
import Button from '@/components/ui/Button'
import { Checkbox } from '@/components/ui/Checkbox'
import FileInput from '@/components/ui/FileInput'
import Input from '@/components/ui/Input'
import Select from '@/components/ui/Select'
import { Tabs } from '@/components/ui/Tabs'
import Text from '@/components/ui/Text'

import styles from './styles.module.css'

type AutoLockTimeout =
  | '1min'
  | '2min'
  | '5min'
  | '10min'
  | '20min'
  | '30min'
  | '1h'
  | 'never'

interface SettingsFields {
  apiUrl: string
  autoLockTimeout: AutoLockTimeout
  useCodePin: boolean
}

const DEFAULT_FIELDS: SettingsFields = {
  apiUrl: '',
  autoLockTimeout: '20min',
  useCodePin: false
}

export default function Settings() {
  const { settings, isLoading: settingsLoading, updateSettings } = useSettings()
  const { settingsTab } = useNavigation()
  const toast = useToast()
  const { isAuthenticated, session } = useAuthSession()
  const { isLocked } = useUnlockState()

  const [fields, setFields] = useState<SettingsFields>(DEFAULT_FIELDS)
  const [originalFields, setOriginalFields] =
    useState<SettingsFields>(DEFAULT_FIELDS)
  const [isSaving, setIsSaving] = useState(false)
  const [activeTab, setActiveTab] = useState<string>(
    isAuthenticated && settingsTab ? settingsTab : 'api'
  )
  const isSavingRef = useRef(false)

  const [preserveFolderStructure, setPreserveFolderStructure] = useState(true)
  const [importDuplicates, setImportDuplicates] = useState(false)

  const [isTestingApi, setIsTestingApi] = useState(false)
  const [apiTestResult, setApiTestResult] = useState<{
    success: boolean
    message: string
  } | null>(null)

  const [showPinSetupModal, setShowPinSetupModal] = useState(false)
  const [showChangePassword, setShowChangePassword] = useState(false)
  const [showDeleteAccount, setShowDeleteAccount] = useState(false)
  const [showPinVerifyModal, setShowPinVerifyModal] = useState(false)
  const [isSavingSecurity, setIsSavingSecurity] = useState(false)

  const { importFile, setImportFile, isImporting, handleImport } =
    useBookmarkImport({
      preserveFolderStructure,
      importDuplicates
    })

  const {
    isExporting,
    exportWithCollections,
    setExportWithCollections,
    hasCollections,
    handleExport
  } = useBookmarkExport()

  const { bookmarks } = useBookmarks()

  useEffect(() => {
    const loadSettings = async () => {
      // Don't reload if we're currently saving (to prevent overwriting user changes)
      if (isSavingRef.current) {
        return
      }

      if (!settingsLoading) {
        // Load API URL separately (global setting - always available)
        const apiUrl = await getApiUrl()

        if (isAuthenticated) {
          // Check if PIN store actually exists for this user - this is the source of truth
          const pinStore = session.userId
            ? await getPinStore(session.userId)
            : null
          const hasPinStore = !!pinStore

          // If settings say useCodePin but PIN_STORE doesn't exist, sync them
          // This prevents the checkbox from being checked when there's no actual PIN
          const actualUseCodePin = settings.useCodePin && hasPinStore

          // If settings are out of sync, update them
          if (settings.useCodePin && !hasPinStore) {
            await updateSettings({
              ...settings,
              useCodePin: false,
              autoLockTimeout: 'never'
            })
          }

          // Load user-specific settings when authenticated
          const loadedFields: SettingsFields = {
            apiUrl: apiUrl,
            autoLockTimeout: actualUseCodePin
              ? (settings.autoLockTimeout as AutoLockTimeout) || '20min'
              : 'never',
            useCodePin: actualUseCodePin
          }
          setFields(loadedFields)
          setOriginalFields(loadedFields)
        } else {
          // When not authenticated, only load API URL with defaults for other fields
          const loadedFields: SettingsFields = {
            apiUrl: apiUrl,
            autoLockTimeout: '20min',
            useCodePin: false
          }
          setFields(loadedFields)
          setOriginalFields(loadedFields)
        }
      }
    }
    loadSettings()
  }, [settingsLoading, settings, isAuthenticated])

  useEffect(() => {
    if (
      !isAuthenticated &&
      (activeTab === 'security' ||
        activeTab === 'popup' ||
        activeTab === 'history' ||
        activeTab === 'import' ||
        activeTab === 'export')
    ) {
      setActiveTab('api')
    }
  }, [isAuthenticated, activeTab])

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault()
    setIsSaving(true)
    try {
      // Save API URL separately (global setting)
      await setApiUrl(fields.apiUrl)

      // Save user-specific settings (without apiUrl)
      await updateSettings({
        showHiddenBookmarks: settings.showHiddenBookmarks,
        autoLockTimeout: fields.autoLockTimeout,
        useCodePin: fields.useCodePin
      })
      setOriginalFields({ ...fields })
    } catch (error) {
      console.error('Error saving settings:', error)
      toast.error('Failed to save settings')
    } finally {
      setIsSaving(false)
    }
  }

  const handlePinSetup = async (pin: string) => {
    try {
      // Verify user is unlocked
      const keystoreData = await getStorageItem<KeystoreData>(
        STORAGE_KEYS.KEYSTORE
      )
      if (!keystoreData) {
        throw new Error('Vault not unlocked. Please ensure you are logged in.')
      }

      if (!session.userId) {
        throw new Error('No user session found')
      }

      // Get vaultId from keystore AAD context
      const vaultId = keystoreData.aadContext.vaultId

      // Create PIN store (setupPin now stores internally with user-specific key)
      await setupPin(pin, keystoreData, session.userId, vaultId)

      // Adjust auto-lock timeout if needed
      const newTimeout =
        fields.autoLockTimeout === 'never' ? '20min' : fields.autoLockTimeout

      // Update fields state
      const updatedFields = {
        ...fields,
        useCodePin: true,
        autoLockTimeout: newTimeout
      }
      setFields(updatedFields)

      // Save settings using current settings from context, not fields state
      const settingsToSave = {
        showHiddenBookmarks: settings.showHiddenBookmarks,
        autoLockTimeout: newTimeout,
        useCodePin: true
      }

      await updateSettings(settingsToSave)

      setShowPinSetupModal(false)
    } catch (error) {
      console.error('[Settings] PIN setup error:', error)
      throw error instanceof Error ? error : new Error('Failed to setup PIN')
    }
  }

  const handlePinVerifySuccess = async (pin: string) => {
    // Get PIN store for this user
    if (!session.userId) {
      throw new Error('No user session found')
    }
    const pinStore = await getPinStore(session.userId)
    if (!pinStore) {
      throw new Error('No PIN configured')
    }

    // Verify PIN
    const isValid = await verifyPin(pin, pinStore)
    if (!isValid) {
      throw new Error('Invalid PIN')
    }

    // PIN is valid, disable PIN mode
    const newFields = {
      ...fields,
      useCodePin: false,
      autoLockTimeout: 'never' as AutoLockTimeout
    }
    setFields(newFields)

    await removePin(session.userId)

    // Save settings - only pass Settings properties, not fields (which includes apiUrl)
    await updateSettings({
      showHiddenBookmarks: settings.showHiddenBookmarks,
      autoLockTimeout: 'never',
      useCodePin: false
    })

    setOriginalFields(newFields)

    // Close modal
    setShowPinVerifyModal(false)
  }

  const handlePinVerifyClose = () => {
    setShowPinVerifyModal(false)
    // Checkbox should remain checked if verification was cancelled
  }

  const handlePinSetupClose = () => {
    setShowPinSetupModal(false)
    // If setup was cancelled, ensure checkbox remains unchecked
    if (!fields.useCodePin) {
      setFields((prev) => ({ ...prev, useCodePin: false }))
    }
  }

  const handleUseCodePinChange = (checked: boolean) => {
    if (!checked && fields.useCodePin) {
      // Require PIN verification to disable PIN mode
      // Don't update checkbox state yet - wait for verification
      setShowPinVerifyModal(true)
    } else if (checked) {
      // Always show PIN setup modal when enabling PIN mode
      // Don't update checkbox state yet - wait for setup to complete
      setShowPinSetupModal(true)
    }
  }

  const saveSecuritySettings = async (
    useCodePin?: boolean,
    autoLockTimeout?: string
  ) => {
    setIsSavingSecurity(true)
    isSavingRef.current = true
    try {
      // Use current settings from context for all values to ensure consistency
      const settingsToSave = {
        showHiddenBookmarks: settings.showHiddenBookmarks,
        autoLockTimeout: autoLockTimeout || settings.autoLockTimeout || '20min',
        useCodePin:
          useCodePin !== undefined ? useCodePin : settings.useCodePin || false
      }

      await updateSettings(settingsToSave)

      // Update local fields to match what was saved
      setFields((prev) => ({
        ...prev,
        autoLockTimeout: settingsToSave.autoLockTimeout as AutoLockTimeout,
        useCodePin: settingsToSave.useCodePin
      }))

      // Update originalFields after successful save
      setOriginalFields((prev) => ({
        ...prev,
        autoLockTimeout: settingsToSave.autoLockTimeout as AutoLockTimeout,
        useCodePin: settingsToSave.useCodePin
      }))
    } catch (error) {
      console.error('[Settings] Error saving settings:', error)
      toast.error('Failed to save settings')
    } finally {
      setIsSavingSecurity(false)
      // Allow useEffect to run again after a short delay
      setTimeout(() => {
        isSavingRef.current = false
      }, 100)
    }
  }

  const handleAutoLockTimeoutChange = async (timeout: AutoLockTimeout) => {
    // Update local state first
    updateField('autoLockTimeout', timeout)
    // Save to storage using the new timeout value
    await saveSecuritySettings(undefined, timeout)
  }

  const updateField = <K extends keyof SettingsFields>(
    key: K,
    value: SettingsFields[K]
  ) => {
    setFields((prev) => ({ ...prev, [key]: value }))
  }

  const handleTestApi = async () => {
    const apiUrl = fields.apiUrl.trim()
    if (!apiUrl) {
      setApiTestResult({
        success: false,
        message: 'Please enter an API URL first'
      })
      return
    }

    setIsTestingApi(true)
    setApiTestResult(null)

    try {
      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), 10000)

      const response = await fetch(apiUrl, {
        method: 'GET',
        signal: controller.signal,
        credentials: 'omit',
        mode: 'cors'
      })

      clearTimeout(timeoutId)

      if (response.ok) {
        setApiTestResult({
          success: true,
          message: 'Connection successful'
        })
      } else {
        setApiTestResult({
          success: false,
          message: `Server returned ${response.status} ${response.statusText}`
        })
      }
    } catch (error) {
      let message = 'Connection failed'
      if (error instanceof Error) {
        if (error.name === 'AbortError') {
          message = 'Connection timed out'
        } else if (error.message.includes('Failed to fetch')) {
          message = 'Unable to reach server'
        } else {
          message = error.message
        }
      }
      setApiTestResult({
        success: false,
        message
      })
    } finally {
      setIsTestingApi(false)
    }
  }

  const hasChanged = JSON.stringify(fields) !== JSON.stringify(originalFields)

  return (
    <div className={styles.component}>
      <div className={styles.content}>
        <div className={styles.container}>
          <Tabs.Root value={activeTab} onValueChange={setActiveTab}>
            <Tabs.List>
              <Tabs.Trigger value='api'>API</Tabs.Trigger>
              <Tabs.Trigger
                value='security'
                disabled={!isAuthenticated || isLocked}
              >
                Security
              </Tabs.Trigger>
              <Tabs.Trigger
                value='popup'
                disabled={!isAuthenticated || isLocked}
              >
                Popup
              </Tabs.Trigger>
              <Tabs.Trigger
                value='history'
                disabled={!isAuthenticated || isLocked}
              >
                History
              </Tabs.Trigger>
              <Tabs.Trigger
                value='import'
                disabled={!isAuthenticated || isLocked}
              >
                Import
              </Tabs.Trigger>
              <Tabs.Trigger
                value='export'
                disabled={!isAuthenticated || isLocked}
              >
                Export
              </Tabs.Trigger>
            </Tabs.List>

            <Tabs.Content value='api'>
              <form onSubmit={handleSaveSettings} className={styles.form}>
                <div className={styles.field}>
                  <Text as='label' size='3' weight='medium'>
                    API Base URL
                  </Text>
                  <div className={styles.inputWithButton}>
                    <Input
                      type='url'
                      placeholder='http://127.0.0.1:3500'
                      value={fields.apiUrl}
                      onChange={(e) => {
                        updateField('apiUrl', e.target.value)
                        setApiTestResult(null)
                      }}
                    />
                    <Button
                      type='button'
                      variant='ghost'
                      color='light'
                      onClick={handleTestApi}
                      disabled={isTestingApi || !fields.apiUrl.trim()}
                    >
                      {isTestingApi && <Loader2 className={styles.spinner} />}
                      {isTestingApi ? 'Testing...' : 'Test'}
                    </Button>
                  </div>
                  {apiTestResult && (
                    <div
                      className={`${styles.testResult} ${apiTestResult.success ? styles.testSuccess : styles.testError}`}
                    >
                      {apiTestResult.success ? (
                        <CheckCircle size={16} />
                      ) : (
                        <XCircle size={16} />
                      )}
                      <Text size='2'>{apiTestResult.message}</Text>
                    </div>
                  )}
                  {isInsecureApiUrl(fields.apiUrl) && (
                    <div
                      role='alert'
                      className={`${styles.testResult} ${styles.testWarning}`}
                    >
                      <TriangleAlert size={16} className={styles.testIcon} />
                      <Text size='2'>
                        This connection is not encrypted: others on the network
                        could take over your account. Use https:// instead.
                      </Text>
                    </div>
                  )}
                  <Text size='2' color='light'>
                    The URL where your Sanctuar API server is running. Default
                    is http://127.0.0.1:3500 for local-first usage.
                  </Text>
                </div>

                <div className={styles.actionsContainer}>
                  <div className={styles.actions}>
                    <Button type='submit' disabled={!hasChanged || isSaving}>
                      {isSaving && <Loader2 className={styles.spinner} />}
                      {isSaving ? 'Saving...' : 'Save'}
                    </Button>
                  </div>
                </div>
              </form>
            </Tabs.Content>

            <Tabs.Content value='security'>
              <div className={styles.form}>
                {isSavingSecurity && (
                  <div className={styles.savingIndicator}>
                    <Loader2 className={styles.spinner} />
                    <Text size='2' color='light'>
                      Saving...
                    </Text>
                  </div>
                )}

                <div className={styles.field}>
                  <Text as='label' size='2'>
                    <Checkbox
                      checked={fields.useCodePin}
                      onChange={(e) => handleUseCodePinChange(e.target.checked)}
                      disabled={isSavingSecurity}
                      label='Use PIN code (6 digits)'
                    />
                  </Text>
                  <Text size='2' color='light'>
                    {fields.useCodePin
                      ? 'Unlocks the vault after an auto-lock or a browser restart.'
                      : 'Without a PIN, your password is needed after each browser restart.'}
                  </Text>
                </div>

                {fields.useCodePin && (
                  <div className={styles.field}>
                    <Text as='label' size='3' weight='medium'>
                      Auto-lock Timeout
                    </Text>
                    <Select
                      value={fields.autoLockTimeout}
                      onChange={(e) =>
                        handleAutoLockTimeoutChange(
                          e.target.value as AutoLockTimeout
                        )
                      }
                      disabled={isSavingSecurity}
                    >
                      <option value='1min'>1 minute</option>
                      <option value='2min'>2 minutes</option>
                      <option value='5min'>5 minutes</option>
                      <option value='10min'>10 minutes</option>
                      <option value='20min'>20 minutes</option>
                      <option value='30min'>30 minutes</option>
                      <option value='1h'>1 hour</option>
                    </Select>
                    <Text size='2' color='light'>
                      Automatically lock the vault after inactivity
                    </Text>
                  </div>
                )}

                <ActiveSessions />

                <div className={styles.actions}>
                  <Button
                    type='button'
                    onClick={() => setShowChangePassword(true)}
                  >
                    Change password
                  </Button>
                  <Button
                    type='button'
                    variant='ghost'
                    className={styles.danger}
                    onClick={() => setShowDeleteAccount(true)}
                  >
                    Delete account
                  </Button>
                </div>
              </div>
            </Tabs.Content>

            <Tabs.Content value='popup'>
              <div className={styles.form}>
                <div className={styles.field}>
                  <Text as='label' size='2'>
                    <Checkbox
                      checked={settings.showSavedBadge !== false}
                      onChange={(e) =>
                        updateSettings({ showSavedBadge: e.target.checked })
                      }
                      label="Show a badge on pages you've already saved"
                    />
                  </Text>
                  <Text size='2' color='light'>
                    A ✓ appears on the Sanctuar icon when the current page is in
                    your vault. It works while the vault is unlocked, once you
                    have opened Sanctuar since the browser started.
                  </Text>
                </div>

                <div className={styles.field}>
                  <Text as='label' size='3' weight='medium'>
                    When I open Sanctuar on a new page
                  </Text>
                  <Select
                    value={settings.popupOpenAction ?? 'form'}
                    onChange={(e) =>
                      updateSettings({
                        popupOpenAction: e.target.value as 'form' | 'save'
                      })
                    }
                  >
                    <option value='form'>Show the form</option>
                    <option value='save'>Save immediately</option>
                  </Select>
                  <Text size='2' color='light'>
                    {settings.popupOpenAction === 'save'
                      ? 'The page is saved in your last collection as soon as the popup opens. Use Undo or Edit on the confirmation. Pages you already saved still open the form.'
                      : 'Review the title, note, collection and tags before saving.'}
                  </Text>
                </div>

                <div className={styles.field}>
                  <Text as='label' size='3' weight='medium'>
                    After saving
                  </Text>
                  <Select
                    value={settings.afterSave ?? 'confirm'}
                    onChange={(e) =>
                      updateSettings({
                        afterSave: e.target.value as 'confirm' | 'close'
                      })
                    }
                  >
                    <option value='confirm'>Show confirmation</option>
                    <option value='close'>Close the popup automatically</option>
                  </Select>
                  <Text size='2' color='light'>
                    {settings.afterSave === 'close'
                      ? 'The confirmation closes itself after about a second, unless you move the mouse over it or press a key.'
                      : 'The confirmation stays open until you click Done.'}
                  </Text>
                </div>
              </div>
            </Tabs.Content>

            <Tabs.Content value='history'>
              <div className={styles.form}>
                <VaultHistory />
              </div>
            </Tabs.Content>

            <Tabs.Content value='import'>
              <div className={styles.form}>
                <div className={styles.field}>
                  <Text as='label' size='3' weight='medium'>
                    Import Bookmarks
                  </Text>
                  <Text size='2' color='light'>
                    Import bookmarks from Sanctuar, Chrome or Firefox export
                    files
                  </Text>
                </div>

                <div className={styles.field}>
                  <FileInput
                    label='Bookmark File'
                    accept='.html,.json,text/html,application/json'
                    value={importFile}
                    onChange={setImportFile}
                    disabled={isImporting}
                    description='Select a bookmark export file (.html or .json) from Sanctuar, Chrome or Firefox'
                  />
                </div>

                <div className={styles.field}>
                  <Text as='label' size='2'>
                    <Checkbox
                      checked={preserveFolderStructure}
                      onChange={(e) =>
                        setPreserveFolderStructure(e.target.checked)
                      }
                      label='Preserve folder structure as Collections'
                    />
                  </Text>
                  <Text size='2' color='light'>
                    Each folder will be created as a Collection with the same
                    name, preserving the original hierarchy
                  </Text>
                </div>

                <div className={styles.field}>
                  <Text as='label' size='2'>
                    <Checkbox
                      checked={importDuplicates}
                      onChange={(e) => setImportDuplicates(e.target.checked)}
                      label='Import duplicate bookmarks'
                    />
                  </Text>
                  <Text size='2' color='light'>
                    When enabled, bookmarks with URLs that already exist will be
                    imported. When disabled, duplicates will be skipped.
                  </Text>
                </div>

                <div className={styles.actionsContainer}>
                  <div className={styles.actions}>
                    <Button
                      onClick={handleImport}
                      disabled={!importFile || isImporting}
                    >
                      {isImporting && <Loader2 className={styles.spinner} />}
                      {isImporting ? 'Importing...' : 'Import Bookmarks'}
                    </Button>
                  </div>
                </div>
              </div>
            </Tabs.Content>

            <Tabs.Content value='export'>
              <div className={styles.form}>
                <div className={styles.field}>
                  <Text as='label' size='3' weight='medium'>
                    Export Bookmarks
                  </Text>
                  <Text size='2' color='light'>
                    Export your bookmarks to an HTML file that Sanctuar, Chrome
                    and Firefox can import. {EXPORT_CONTENTS} Browsers do not
                    import the notes and descriptions, and show hidden bookmarks
                    like the others.
                  </Text>
                </div>

                <div className={styles.field}>
                  <Text size='2' color='light'>
                    {bookmarks.length === 0
                      ? 'No bookmarks to export'
                      : `Ready to export ${bookmarks.length} bookmark${bookmarks.length === 1 ? '' : 's'}`}
                  </Text>
                </div>

                <div className={styles.field}>
                  <Text as='label' size='2'>
                    <Checkbox
                      checked={exportWithCollections}
                      onChange={(e) =>
                        setExportWithCollections(e.target.checked)
                      }
                      disabled={!hasCollections}
                      label='Export with Collections as folders'
                    />
                  </Text>
                  <Text size='2' color='light'>
                    {hasCollections
                      ? 'Organize bookmarks into folders based on your Collections hierarchy'
                      : 'No Collections available. Create Collections to enable folder export.'}
                  </Text>
                </div>

                <div className={styles.actionsContainer}>
                  <div className={styles.actions}>
                    <Button
                      onClick={handleExport}
                      disabled={bookmarks.length === 0 || isExporting}
                    >
                      {isExporting && <Loader2 className={styles.spinner} />}
                      {isExporting ? 'Exporting...' : 'Export Bookmarks'}
                    </Button>
                  </div>
                </div>
              </div>
            </Tabs.Content>
          </Tabs.Root>
        </div>
      </div>

      <ChangePasswordModal
        open={showChangePassword}
        onClose={() => setShowChangePassword(false)}
      />

      <DeleteAccountModal
        open={showDeleteAccount}
        onClose={() => setShowDeleteAccount(false)}
      />

      <PinSetupModal
        open={showPinSetupModal}
        onClose={handlePinSetupClose}
        onSuccess={handlePinSetup}
      />

      <PinVerifyModal
        open={showPinVerifyModal}
        onClose={handlePinVerifyClose}
        onSuccess={handlePinVerifySuccess}
        description='Enter your PIN to disable PIN unlock'
      />
    </div>
  )
}
