import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import SmartSearch from '@/components/parts/Bookmarks/SmartSearch'

import { manifest, tag } from '../../helpers/manifest'
import { startFrom, TestProviders } from '../../helpers/manifest-provider'

vi.mock(
  '@/components/hooks/providers/useManifestProvider',
  async () =>
    (await import('../../helpers/manifest-provider')).manifestProviderMock
)

const onTags = vi.fn()

function Search() {
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  return (
    <TestProviders>
      <SmartSearch
        searchQuery={query}
        selectedTags={selected}
        onSearchChange={setQuery}
        onSelectedTagsChange={(tags) => {
          onTags(tags)
          setSelected(tags)
        }}
      />
    </TestProviders>
  )
}

const input = () => screen.getByRole<HTMLInputElement>('combobox')

describe('SmartSearch', () => {
  beforeEach(() => {
    startFrom(manifest({ tags: [tag('react'), tag('recipes')] }))
  })

  it('Enter keeps the text search, even when a tag matches', async () => {
    const user = userEvent.setup()
    render(<Search />)
    await user.type(input(), 're')
    expect(screen.getAllByRole('option')).toHaveLength(2)

    await user.keyboard('{Enter}')
    expect(input()).toHaveValue('re')
    expect(onTags).not.toHaveBeenCalled()
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('resting the pointer on a tag does not make Enter pick it', async () => {
    const user = userEvent.setup()
    render(<Search />)
    await user.type(input(), 're')
    await user.hover(screen.getAllByRole('option')[1])
    await user.keyboard('{Enter}')
    expect(onTags).not.toHaveBeenCalled()
  })

  it('Enter picks a tag chosen with the arrow keys', async () => {
    const user = userEvent.setup()
    render(<Search />)
    await user.type(input(), 're')
    await user.keyboard('{ArrowDown}{ArrowDown}')
    const options = screen.getAllByRole('option')
    expect(options[1]).toHaveAttribute('aria-selected', 'true')
    expect(input()).toHaveAttribute('aria-activedescendant', options[1].id)

    await user.keyboard('{Enter}')
    expect(onTags).toHaveBeenLastCalledWith(['recipes'])
    expect(input()).toHaveValue('')
  })

  it('a click picks a tag and leaves the focus in the field', async () => {
    const user = userEvent.setup()
    render(<Search />)
    await user.type(input(), 'rea')
    await user.click(screen.getByRole('option', { name: 'react' }))
    expect(onTags).toHaveBeenLastCalledWith(['react'])
    expect(input()).toHaveFocus()
  })

  it('Escape closes the suggestions and keeps the text', async () => {
    const user = userEvent.setup()
    render(<Search />)
    await user.type(input(), 're')
    await user.keyboard('{ArrowDown}{Escape}{Enter}')
    expect(input()).toHaveValue('re')
    expect(onTags).not.toHaveBeenCalled()
  })
})
