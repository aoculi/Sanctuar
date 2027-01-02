import { screen, waitFor, within } from '@testing-library/react'
import type { Root } from 'react-dom/client'
import { vi } from 'vitest'

import { ChromeStorage } from '../../helpers/chrome-storage'
import { installLocks } from '../../helpers/locks'
import wxtConfig from '../../../wxt.config'
import { browserFetch, EXTENSION_ID } from './network'
import { server } from './server'

type Callback<T> = ((result: T) => void) | undefined
type Tab = {
  id: number
  url: string
  title: string
  active?: boolean
  windowId?: number
  index?: number
  /** What the page says about itself, for the script that the popup runs in it */
  description?: string
}
export type SentRequest = { name: string; body: string; status?: number }

/**
 * What happens to a request instead of the usual:
 * - 'offline': it never reaches the server
 * - 'lost': it does, but the answer never comes back
 * - 'slow': it waits until `release()`
 * - an answer of something in front of the server, such as a proxy
 */
type Trouble = 'offline' | 'lost' | 'slow' | { status: number; body: unknown }

const USER_AGENTS = {
  chrome:
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
  firefox:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0'
}

const ENTRY_POINTS = {
  popup: () => import('@/entrypoints/popup/main'),
  library: () => import('@/entrypoints/app/main')
}

/** What the extension may use, as written in its manifest */
const PERMISSIONS = {
  chrome: permissionsOf({ browser: 'chrome', manifestVersion: 3 }),
  firefox: permissionsOf({ browser: 'firefox', manifestVersion: 2 })
}
function permissionsOf(target: { browser: string; manifestVersion: number }) {
  const { manifest } = wxtConfig
  if (typeof manifest !== 'function') throw new Error('Not the expected config')
  return (manifest(target as never) as { permissions: string[] }).permissions
}

declare global {
  /** Roots made by the entry points, which keep them to themselves (see setup.ts) */
  var createdRoots: Root[]
}
globalThis.createdRoots = []

/** One open page of the extension */
export class Page {
  isOpen = true

  constructor(
    readonly kind: 'popup' | 'library',
    readonly element: HTMLElement,
    private root: Root
  ) {}

  /** Queries for this page only. Dialogs are outside: see `dialog` */
  get view() {
    return within(this.element)
  }

  close() {
    if (!this.isOpen) return
    this.isOpen = false
    this.root.unmount()
    this.element.remove()
  }
}

let lastAddress = 0
let current: Browser | null = null

/** The browser that the user has in front of them */
export const currentBrowser = () => {
  if (!current) throw new Error('No browser: call openBrowser() first')
  return current
}

/**
 * A browser with the extension, on a device of its own. Its pages are the real
 * entry points, each with its own copy of the modules, like in a browser. Only one
 * browser is in front at a time: `use()` switches.
 */
export class Browser {
  storage = new ChromeStorage()
  pages: Page[] = []
  tabs: Tab[] = []
  /** Addresses opened in a new tab, by a link or by the extension */
  opened: string[] = []
  downloads: { name: string; content: Blob }[] = []
  requests: SentRequest[] = []
  badge = new Map<number | undefined, string>()
  /** What the user answers when asked for access to all sites */
  allowsSites = true
  /** Web pages, for the extension to read: address -> HTML */
  sites: Record<string, string> = {}
  /** Addresses that the extension itself contacted, other than the API */
  contacted: string[] = []

  isOnline = true
  private troubles: { name: string; how: Trouble; left: number }[] = []
  private waiting: (() => void)[] = []
  private inFlight = 0

  private events = new Map<string, Set<(...args: any[]) => unknown>>()
  /** Of the background */
  private timers: { id: ReturnType<typeof setInterval>; run: () => void }[] = []
  private alarms = new Set<string>()
  /** Limits of the server are per address */
  address = `10.0.${++lastAddress >> 8}.${lastAddress & 255}`

  private chrome: ReturnType<Browser['makeChrome']>

  constructor(private product: keyof typeof USER_AGENTS = 'chrome') {
    this.chrome = this.makeChrome()
    this.storage.seed({ api_url: `http://127.0.0.1:${server.port}` })
  }

  /** Bring this browser to the front */
  use() {
    current = this
    vi.stubGlobal('chrome', this.chrome)
    vi.stubGlobal('browser', this.isFirefox ? this.chrome : undefined)
    this.showConnection()
    vi.stubGlobal('fetch', this.fetch)
    // What a popup does when it is done
    vi.stubGlobal('close', () =>
      setTimeout(() => this.pages.findLast(({ isOpen }) => isOpen)?.close())
    )
    document.onclick = this.followLink
    this.catchDownloads()
    installLocks()
    return this
  }

  /** A click on a link, or the app clicking its own link to download a file */
  private followLink = (event: Event) => {
    const link = (event.target as Element).closest?.('a')
    if (!link || event.defaultPrevented) return
    event.preventDefault()
    if (link.hasAttribute('download')) {
      const content = this.files.get(link.href)
      if (!content) throw new Error(`Nothing to download at ${link.href}`)
      this.downloads.push({ name: link.download, content })
    } else {
      this.opened.push(link.href)
    }
  }

  private files = new Map<string, Blob>()
  private catchDownloads() {
    vi.spyOn(URL, 'createObjectURL').mockImplementation((content) => {
      const address = `blob:${this.files.size}`
      this.files.set(address, content as Blob)
      return address
    })
  }

  /** Start the background script, as the browser does when it starts */
  async start() {
    this.use()
    vi.resetModules()
    vi.stubGlobal('defineBackground', (main: () => void) => main)
    const background = (await import('@/entrypoints/background'))
      .default as unknown as () => void
    const realSetInterval = globalThis.setInterval
    globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
      const id = realSetInterval(...args)
      this.timers.push({ id, run: args[0] as () => void })
      return id
    }) as typeof setInterval
    background()
    globalThis.setInterval = realSetInterval
    return this
  }

  private async open(kind: Page['kind'], address: string): Promise<Page> {
    this.use()
    window.history.replaceState(null, '', address)
    // The entry point looks for #root: no other page may have it
    document.getElementById('root')?.removeAttribute('id')
    const element = document.createElement('div')
    element.id = 'root'
    document.body.append(element)
    // Each page of a browser runs its own copy of the code
    vi.resetModules()
    await ENTRY_POINTS[kind]()
    const page = new Page(kind, element, globalThis.createdRoots.pop()!)
    this.pages.push(page)
    return page
  }

  openPopup = () => this.open('popup', '/popup.html')
  openLibrary = (route?: 'settings' | 'tags' | 'help') =>
    this.open('library', `/app.html${route ? `?route=${route}` : ''}`)

  closePages() {
    for (const page of this.pages) page.close()
    this.pages = []
  }

  private stop() {
    this.closePages()
    this.timers.forEach(({ id }) => clearInterval(id))
    this.timers = []
    this.alarms.clear()
    this.events.clear()
    this.storage.closeBrowser()
    this.badge.clear()
  }

  /** Close the browser, without signing out, and start it again */
  async restart() {
    this.stop()
    return this.start()
  }

  /** At the end of a test */
  destroy() {
    this.stop()
    this.isOnline = true
    this.showConnection()
    this.waiting.splice(0).forEach((go) => go())
  }

  // --- Network ---------------------------------------------------------------

  setOnline(isOnline: boolean) {
    this.isOnline = isOnline
    this.showConnection()
    window.dispatchEvent(new Event(isOnline ? 'online' : 'offline'))
  }

  private showConnection() {
    Object.defineProperty(window.navigator, 'onLine', {
      configurable: true,
      value: this.isOnline
    })
  }

  /**
   * @param name - Method and path, like 'POST /auth/login'. 'PUT /vault/manifest'
   *   is a save
   * @param times - Infinity until `repair()`
   */
  trouble(name: string, how: Trouble, times = 1) {
    this.troubles.push({ name, how, left: times })
  }

  repair() {
    this.troubles = []
    this.release()
  }

  /** Let the 'slow' requests go */
  release() {
    this.waiting.splice(0).forEach((go) => go())
  }

  /** Wait until no request is on its way */
  settle = () =>
    waitFor(() => {
      if (this.inFlight > 0) throw new Error('Requests are still on their way')
    })

  /** Names of the requests so far, such as 'POST /auth/login' */
  sent = (name: string) => this.requests.filter((r) => r.name === name)

  private fetch = async (input: string, init: RequestInit = {}) => {
    const url = new URL(input)
    if (url.port !== String(server.port)) return this.fetchSite(url.href)

    const request: SentRequest = {
      name: `${init.method ?? 'GET'} ${url.pathname}`,
      body: (init.body as string | undefined) ?? ''
    }
    this.requests.push(request)
    const failed = new TypeError('Failed to fetch')
    if (!this.isOnline) throw failed

    const trouble = this.troubles.find(
      (t) => t.left > 0 && t.name === request.name
    )
    if (trouble) trouble.left--
    const how = trouble?.how
    if (how === 'offline') throw failed
    if (typeof how === 'object') {
      request.status = how.status
      return new Response(JSON.stringify(how.body), { status: how.status })
    }

    this.inFlight++
    try {
      if (how === 'slow') {
        await new Promise<void>((go) => this.waiting.push(go))
      }
      const response = await browserFetch(url, init, {
        address: this.address,
        userAgent: USER_AGENTS[this.product]
      })
      request.status = response.status
      // The page that asked closed meanwhile: nobody is there for the answer
      if (how === 'lost') throw failed
      return response
    } finally {
      this.inFlight--
    }
  }

  private fetchSite(address: string): Response {
    this.contacted.push(address)
    const html = this.sites[address]
    if (html === undefined) {
      // Above all not the API that a developer runs on the default port
      throw new TypeError(
        `Failed to fetch: no such site in this test: ${address}`
      )
    }
    const response = new Response(html, {
      headers: { 'Content-Type': 'text/html; charset=utf-8' }
    })
    Object.defineProperty(response, 'url', { value: address })
    return response
  }

  // --- chrome.* --------------------------------------------------------------

  private event(name: string) {
    return {
      addListener: (listener: (...args: any[]) => unknown) =>
        void this.listenersOf(name).add(listener),
      removeListener: (listener: (...args: any[]) => unknown) =>
        void this.listenersOf(name).delete(listener)
    }
  }

  private listenersOf(name: string) {
    let listeners = this.events.get(name)
    if (!listeners) this.events.set(name, (listeners = new Set()))
    return listeners
  }

  private emit(name: string, ...args: unknown[]) {
    for (const listener of [...this.listenersOf(name)]) listener(...args)
  }

  /**
   * What the background does by itself when time passes. Chrome stops it after 30
   * seconds, and only an alarm wakes it up. In Firefox its timers keep running.
   */
  runBackground() {
    if (this.isFirefox) {
      for (const { run } of this.timers) run()
      return
    }
    if (this.alarms.size === 0) {
      throw new Error('Nothing wakes the background up: it set no alarm')
    }
    for (const name of this.alarms) this.emit('alarm', { name })
  }

  /** The user goes to this page, in the tab in front */
  visit(tab: Omit<Tab, 'id'>) {
    for (const other of this.tabs) other.active = false
    const opened = {
      id: this.tabs.length + 1,
      windowId: 1,
      index: this.tabs.length,
      active: true,
      ...tab
    }
    this.tabs.push(opened)
    this.emit('tabUpdated', opened.id, { status: 'complete' }, opened)
    return opened
  }

  private get isFirefox() {
    return this.product === 'firefox'
  }

  private makeChrome() {
    const permissions = PERMISSIONS[this.product]
    const answer = <T>(result: T, callback: Callback<T>) => {
      if (!callback) return Promise.resolve(result)
      queueMicrotask(() => callback(result))
      return undefined
    }
    const runtime = {
      id: EXTENSION_ID,
      lastError: undefined as { message: string } | undefined,
      getURL: (path: string) =>
        `chrome-extension://${EXTENSION_ID}/${path.replace(/^\//, '')}`,
      getManifest: () => ({ version: '0.0.0', permissions }),
      onMessage: this.event('message'),
      sendMessage: (message: unknown, callback?: (reply?: unknown) => void) => {
        const sender = { id: EXTENSION_ID, url: runtime.getURL('popup.html') }
        const reply = (result?: unknown) =>
          queueMicrotask(() => callback?.(result))
        const listeners = [...this.listenersOf('message')]
        const willAnswer = listeners
          .map((listener) => listener(message, sender, reply))
          .includes(true)
        if (!willAnswer) reply()
      }
    }
    const describe = (id: number) =>
      this.tabs.find((tab) => tab.id === id)?.description
    const action = {
      setIcon: async () => {},
      setBadgeBackgroundColor: async () => {},
      setBadgeText: async (badge: { text: string; tabId?: number }) =>
        void this.badge.set(badge.tabId, badge.text)
    }
    return {
      storage: this.storage.api,
      runtime,
      tabs: {
        query: (
          filter: { active?: boolean },
          callback?: (tabs: Tab[]) => void
        ) =>
          answer(
            this.tabs.filter((tab) => !filter.active || tab.active),
            callback
          ),
        get: (id: number) =>
          Promise.resolve(this.tabs.find((tab) => tab.id === id)),
        create: ({ url }: { url: string }) => void this.opened.push(url),
        onActivated: this.event('tabActivated'),
        onUpdated: this.event('tabUpdated'),
        ...(this.isFirefox && {
          executeScript: async (id: number) => [describe(id)]
        })
      },
      ...(permissions.includes('scripting') && {
        scripting: {
          executeScript: async ({ target }: { target: { tabId: number } }) => [
            { result: describe(target.tabId) }
          ]
        }
      }),
      permissions: { request: async () => this.allowsSites },
      ...(this.isFirefox ? { browserAction: action } : { action }),
      ...(permissions.includes('alarms') && {
        alarms: {
          create: (name: string) => void this.alarms.add(name),
          onAlarm: this.event('alarm')
        }
      }),
      windows: { WINDOW_ID_NONE: -1, onFocusChanged: this.event('focus') }
    }
  }
}

const browsers: Browser[] = []

/** A new device with the extension just installed, in front */
export function openBrowser(product?: keyof typeof USER_AGENTS) {
  const browser = new Browser(product)
  browsers.push(browser)
  return browser.start()
}

export const closeAllBrowsers = () =>
  browsers.splice(0).forEach((browser) => browser.destroy())

/** The open dialog. It is outside of the page, as in the real one */
export const dialog = async (name?: string | RegExp) =>
  within(await screen.findByRole('dialog', name ? { name } : undefined))
