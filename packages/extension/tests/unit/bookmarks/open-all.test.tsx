import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'

import CollectionTree from '@/components/parts/CollectionTree'
import { openUrlsInTabs } from '@/lib/tabs'

import { bookmark, collection, manifest } from '../../helpers/manifest'
import { startFrom, TestProviders } from '../../helpers/manifest-provider'

vi.mock(
  '@/components/hooks/providers/useManifestProvider',
  async () =>
    (await import('../../helpers/manifest-provider')).manifestProviderMock
)
vi.mock('@/lib/tabs', () => ({ openUrlsInTabs: vi.fn() }))

const user = userEvent.setup()
const opened = () =>
  vi.mocked(openUrlsInTabs).mock.calls.flatMap(([urls]) => urls)

/** A collection with `count` pages and the addresses in `others` */
async function show(count: number, others: string[] = []) {
  const inCollection = { collectionId: 'c' }
  startFrom(
    manifest({
      collections: [collection('c', { name: 'News' })],
      items: [
        ...Array.from({ length: count }, (_, i) =>
          bookmark(`p${i}`, inCollection)
        ),
        ...others.map((url, i) => bookmark(`o${i}`, { ...inCollection, url })),
        bookmark('hidden', { ...inCollection, hidden: true })
      ]
    })
  )
  render(
    <TestProviders>
      <CollectionTree
        selectedCollectionId={null}
        onSelectCollection={() => {}}
      />
    </TestProviders>
  )
  await act(async () => {})
}
const openAll = () =>
  user.click(screen.getByRole('button', { name: 'Open all bookmarks of News' }))

beforeEach(() => void vi.mocked(openUrlsInTabs).mockClear())

it('opens a few at once', async () => {
  await show(5, ['javascript:alert(1)', 'file:///etc/hosts'])
  await openAll()
  expect(opened()).toHaveLength(5)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('asks first if there are many, and says how many will open', async () => {
  await show(6, ['data:text/html,x'])
  await openAll()
  expect(
    await screen.findByRole('dialog', { name: 'Open 6 tabs?' })
  ).toBeVisible()
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(opened()).toEqual([])

  await openAll()
  await user.click(await screen.findByRole('button', { name: 'Open 6 tabs' }))
  await waitFor(() => expect(opened()).toHaveLength(6))
})

it('is not offered if nothing in it can be opened', async () => {
  await show(0, ['javascript:alert(1)'])
  expect(screen.queryByRole('button', { name: /^Open all/ })).toBeNull()
})
