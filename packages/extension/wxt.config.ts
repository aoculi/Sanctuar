import path from 'path'
import { fileURLToPath } from 'url'
import { defineConfig } from 'wxt'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

// See https://wxt.dev/api/config.html
export default defineConfig({
  srcDir: 'src',
  outDir: 'dist',
  modules: ['@wxt-dev/module-react', '@wxt-dev/auto-icons'],
  vite: () => ({
    resolve: {
      alias: {
        '@': path.resolve(__dirname, 'src')
      }
    }
  }),
  autoIcons: {
    developmentIndicator: false
  },
  // Disable browser reload to avoid connection errors
  // The extension will still be built, but WXT won't try to reload it automatically
  webExt: {
    disabled: true
  },

  manifest: ({ manifestVersion }) => ({
    name: 'Sanctuar',
    description: 'A secure, privacy-focused local vault for managing and organizing your browser bookmarks.',
    // Asked for when it is needed, see lib/siteAccess
    ...(manifestVersion === 3
      ? { optional_host_permissions: ['<all_urls>'] }
      : { optional_permissions: ['<all_urls>'] }),
    // "activeTab": read the description of the page that the popup is opened on.
    // MV3 also needs "scripting" for that, Firefox MV2 has tabs.executeScript.
    // "tabs": addresses and titles, for "Save all tabs" and the saved badge.
    // "favicon": the icons that Chrome remembers, without a request (lib/icons)
    permissions:
      manifestVersion === 3
        ? ['storage', 'tabs', 'activeTab', 'scripting', 'alarms', 'favicon']
        : ['storage', 'tabs', 'activeTab'],
    // First one where storage.local has room for the largest vault, and after
    // storage.session appeared (Firefox: see strict_min_version)
    ...(manifestVersion === 3 ? { minimum_chrome_version: '114' } : {}),
    // Keyboard shortcut that opens the popup (users can remap it in
    // about:addons → Manage Extension Shortcuts / chrome://extensions/shortcuts)
    commands: {
      [manifestVersion === 2 ? '_execute_browser_action' : '_execute_action']: {
        suggested_key: { default: 'Alt+Shift+B', mac: 'Alt+Shift+B' },
        description: 'Save the current page to Sanctuar'
      }
    },
    content_security_policy: {
      extension_pages:
        "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; worker-src 'self'; img-src 'self' data: blob:;"
    },
    browser_specific_settings: {
      chrome: {
        id: '@sanctuar'
      },
      gecko: {
        id: '@sanctuar',
        strict_min_version: '115.0',
        data_collection_permissions: {
          required: ['none']
        }
      },
      edge: {
        id: '@sanctuar'
      }
    } as any
  })
})
