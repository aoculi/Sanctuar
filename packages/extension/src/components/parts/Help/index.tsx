import { Globe, Keyboard, Link, Lock, Shield, Terminal } from 'lucide-react'

import Text from '@/components/ui/Text'

import styles from './styles.module.css'

const GITHUB_URL = 'https://github.com/aoculi/sanctuar'

export default function Help() {
  return (
    <div className={styles.component}>
      <div className={styles.content}>
        <div className={styles.container}>
          <div className={styles.header}>
            <Text size='5' weight='medium'>
              Getting Started with Sanctuar
            </Text>
            <Text size='2' color='light'>
              A bookmark manager that encrypts your bookmarks on your device
            </Text>
          </div>

          <div className={styles.section}>
            <div className={styles.step}>
              <div className={styles.stepNumber}>
                <Terminal size={16} />
              </div>
              <div className={styles.stepContent}>
                <Text size='3' weight='medium'>
                  1. Start the API Server
                </Text>
                <Text size='2' color='light'>
                  Run the Sanctuar API on your local machine (default:{' '}
                  <code>http://127.0.0.1:3500</code>)
                </Text>
              </div>
            </div>

            <div className={styles.step}>
              <div className={styles.stepNumber}>
                <Globe size={16} />
              </div>
              <div className={styles.stepContent}>
                <Text size='3' weight='medium'>
                  2. Configure API URL
                </Text>
                <Text size='2' color='light'>
                  Open <strong>Settings</strong> and set your API Base URL if
                  different from the default
                </Text>
              </div>
            </div>

            <div className={styles.step}>
              <div className={styles.stepNumber}>
                <Shield size={16} />
              </div>
              <div className={styles.stepContent}>
                <Text size='3' weight='medium'>
                  3. Create an Account
                </Text>
                <Text size='2' color='light'>
                  Register a new account. Your master key is derived from your
                  password using Argon2id
                </Text>
              </div>
            </div>

            <div className={styles.step}>
              <div className={styles.stepNumber}>
                <Lock size={16} />
              </div>
              <div className={styles.stepContent}>
                <Text size='3' weight='medium'>
                  4. Start Adding Bookmarks
                </Text>
                <Text size='2' color='light'>
                  All bookmarks are encrypted client-side before being stored.
                  Your data stays private
                </Text>
              </div>
            </div>

            <div className={styles.step}>
              <div className={styles.stepNumber}>
                <Keyboard size={16} />
              </div>
              <div className={styles.stepContent}>
                <Text size='3' weight='medium'>
                  5. Save without the mouse
                </Text>
                <Text size='2' color='light'>
                  Press <code>Alt+Shift+B</code> to open Sanctuar on any page,
                  type a note, then <code>Ctrl/⌘+Enter</code> to save. Change
                  the shortcut in your browser&apos;s extension shortcuts
                  settings
                </Text>
              </div>
            </div>
          </div>

          <div className={styles.features}>
            <Text size='4' weight='medium'>
              Security Features
            </Text>
            <div className={styles.featureList}>
              <div className={styles.feature}>
                <Text size='2' color='light'>
                  <strong>Client-side encryption</strong> - Argon2id KDF +
                  XChaCha20-Poly1305 + HKDF-SHA-256
                </Text>
              </div>
              <div className={styles.feature}>
                <Text size='2' color='light'>
                  <strong>Encrypted storage</strong> - The server stores your
                  bookmarks encrypted, and signing in doesn&apos;t send it your
                  password. Accounts from older versions send it one last time
                  to switch, after asking you
                </Text>
              </div>
              <div className={styles.feature}>
                <Text size='2' color='light'>
                  <strong>Optimistic concurrency</strong> - ETags prevent sync
                  conflicts
                </Text>
              </div>
            </div>
          </div>

          <a
            href={GITHUB_URL}
            target='_blank'
            rel='noopener noreferrer'
            className={styles.githubLink}
          >
            <Link size={18} />
            <Text size='2' weight='medium'>
              View on GitHub
            </Text>
          </a>
        </div>
      </div>
    </div>
  )
}
