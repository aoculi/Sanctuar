import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import BookmarksView from '@/components/parts/BookmarksView'

import { bookmark, manifest } from '../../helpers/manifest'
import {
  getManifest,
  startFrom,
  TestProviders
} from '../../helpers/manifest-provider'

vi.mock(
  '@/components/hooks/providers/useManifestProvider',
  async () =>
    (await import('../../helpers/manifest-provider')).manifestProviderMock
)

const COUNT = 200
const ROW_HEIGHT = 50
let scrollTop = 0

const row = (id: string) =>
  document.querySelector<HTMLElement>(
    `[data-bookmark-row="${id}"], [data-trash-row="${id}"]`
  )!
const rows = () => document.querySelectorAll('[data-bookmark-row]')
/** With its buttons, unlike the rows that are far from the screen */
const isComplete = (id: string) => !!row(id).querySelector('button')
const scrollTo = (top: number) =>
  act(() => {
    scrollTop = top
    document.dispatchEvent(new Event('scroll'))
  })

const show = (searchQuery = '') => (
  <TestProviders>
    <BookmarksView
      searchQuery={searchQuery}
      selectedTags={[]}
      onSearchChange={() => {}}
      onSelectedTagsChange={() => {}}
    />
  </TestProviders>
)

beforeEach(() => {
  scrollTop = 0
  // There is no layout here: put the rows of each list one below the other
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
    function (this: Element) {
      const index = this.parentElement
        ? Array.prototype.indexOf.call(this.parentElement.children, this)
        : 0
      return new DOMRect(0, index * ROW_HEIGHT - scrollTop, 800, ROW_HEIGHT)
    }
  )
  startFrom(
    manifest({
      items: Array.from({ length: COUNT }, (_, i) =>
        bookmark(`b${i}`, {
          title: `Item ${i}`,
          url: 'about:blank',
          order: i
        })
      )
    })
  )
})
afterEach(() => vi.restoreAllMocks())

describe('a long list', () => {
  it('has every title and link, but buttons only near the screen', () => {
    render(show())
    expect(rows()).toHaveLength(COUNT)
    expect(row('b100')).toHaveTextContent('Item 100')
    expect(row('b100').querySelector('a')).not.toBeNull()
    expect(isComplete('b5')).toBe(true)
    expect(isComplete('b100')).toBe(false)
    // Where Shift+Tab enters the list
    expect(isComplete('b199')).toBe(true)

    scrollTo(100 * ROW_HEIGHT)
    expect(isComplete('b100')).toBe(true)
    expect(isComplete('b5')).toBe(false)
  })

  it('keeps the row that has the focus complete when scrolled away', () => {
    render(show())
    const button = row('b5').querySelector<HTMLElement>('[title="Edit"]')!
    act(() => button.focus())
    scrollTo(100 * ROW_HEIGHT)
    expect(button).toHaveFocus()
    expect(isComplete('b6')).toBe(true)
  })

  it('keeps the dragged row complete, and drops it on a far one', async () => {
    render(show())
    const wrapper = row('b5').parentElement!
    act(
      () =>
        void wrapper.dispatchEvent(new Event('dragstart', { bubbles: true }))
    )
    scrollTo(100 * ROW_HEIGHT)
    expect(isComplete('b5')).toBe(true)

    const target = row('b100').parentElement!
    const drop = (type: string) =>
      act(async () => {
        const event = new MouseEvent(type, { bubbles: true, cancelable: true })
        Object.defineProperty(event, 'clientY', { value: 1 })
        target.dispatchEvent(event)
      })
    await drop('dragover')
    await drop('drop')
    const order = [...getManifest().items!]
      .sort((a, b) => a.order! - b.order!)
      .map((b) => b.id)
    expect(order.indexOf('b5')).toBe(order.indexOf('b100') - 1)
    expect(order).toHaveLength(COUNT)
  })

  it('selects all that match the search, drawn or not, and nothing else', async () => {
    const user = userEvent.setup()
    const { rerender } = render(show('item 1'))
    await user.click(screen.getByLabelText('Select all bookmarks'))
    const selected = () =>
      [...rows()].filter((r) => r.className.includes('selected')).length
    const found = rows().length
    expect(found).toBeGreaterThan(50)
    expect(found).toBeLessThan(COUNT)
    expect(selected()).toBe(found)

    rerender(show(''))
    await waitFor(() => expect(rows()).toHaveLength(COUNT))
    expect(selected()).toBe(found)
  })

  it('gives the focus to the next row after a delete', async () => {
    const user = userEvent.setup()
    render(show())
    scrollTo(100 * ROW_HEIGHT)
    await user.click(row('b100').querySelector('[title="Delete"]')!)
    await user.click(screen.getByRole('button', { name: 'Delete bookmark' }))
    await waitFor(() => expect(row('b101').querySelector('a')).toHaveFocus())
  })

  it('keeps the focus on the pin button of a row that moved far away', async () => {
    const user = userEvent.setup()
    startFrom({
      ...getManifest(),
      items: getManifest().items!.map((b) =>
        b.id === 'b150' ? { ...b, pinned: true } : b
      )
    })
    render(show())
    await user.click(row('b150').querySelector('[title="Unpin"]')!)
    await waitFor(() =>
      expect(row('b150').querySelector('[title="Pin"]')).toHaveFocus()
    )
  })

  it('works the same way in the trash', async () => {
    const user = userEvent.setup()
    startFrom(
      manifest({
        trash: getManifest().items!.map((b) => ({
          ...b,
          deleted_at: Date.now() - 1000 - b.order!
        }))
      })
    )
    render(show())
    await user.click(screen.getByRole('button', { name: /^Trash/ }))
    await waitFor(() => expect(row('b199')).not.toBeNull())
    expect(isComplete('b5')).toBe(true)
    expect(isComplete('b100')).toBe(false)
    expect(screen.getByLabelText('Select Item 100')).toBeInTheDocument()

    await user.click(screen.getByLabelText('Select all deleted bookmarks'))
    await user.click(screen.getByRole('button', { name: 'Restore' }))
    await waitFor(() => expect(getManifest().items).toHaveLength(COUNT))
  })
})
