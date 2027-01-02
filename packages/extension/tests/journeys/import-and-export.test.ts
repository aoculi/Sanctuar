import { waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'

import { openBrowser, type Browser } from './support/browser'
import {
  addBookmark,
  collectionNamed,
  createAccount,
  createCollection,
  dragCollection,
  expectList,
  expectListed,
  expectMessage,
  expectOpen,
  importFile,
  onAnotherDevice,
  openCollection,
  openPage,
  openSettings,
  press,
  row,
  titles,
  user
} from './support/steps'

/** As browsers write it */
const BROWSER_FILE = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
  <DT><A HREF="https://news.example/" ADD_DATE="1700000000">News &amp; weather</A>
  <DT><H3>Kitchen</H3>
  <DL><p>
    <DT><A HREF="https://bread.example/" ADD_DATE="1700000001" TAGS="baking">Sourdough</A>
    <DT><A HREF="javascript:alert(1)">A bookmarklet</A>
  </DL><p>
</DL><p>`

let sam: Browser
let login: string
let number = 0
beforeEach(async () => {
  sam = await openBrowser()
  login = `sam${++number}@example.com`
})

const inLibrary = async () => {
  const library = await openPage('library')
  await expectOpen(library)
  return library
}

describe('Importing the bookmarks of a browser', () => {
  beforeEach(async () => {
    ;(await createAccount('library', { login })).close()
  })

  it('brings folders, tags and titles, and says what it left out', async () => {
    const settings = await importFile(
      BROWSER_FILE,
      /^Successfully imported 2 bookmarks, 1 collection, 1 tag\. Skipped 1 bookmarklet/
    )
    settings.close()
    const other = await onAnotherDevice({ login })
    await expectListed(other, 'News & weather', 'Sourdough')
    await (await row(other, 'Sourdough')).findByText('baking')
    await openCollection(other, 'Kitchen')
    await expectList(other, ['Sourdough'])
  })

  it('can leave the folders out', async () => {
    const settings = await openSettings('Import')
    await user.click(
      settings.view.getByLabelText('Preserve folder structure as Collections')
    )
    await user.upload(
      settings.element.querySelector<HTMLInputElement>('input[type=file]')!,
      new File([BROWSER_FILE], 'bookmarks.html')
    )
    await press(settings.view, 'Import Bookmarks')
    await expectMessage(/^Successfully imported 2 bookmarks, 1 tag\./)
    settings.close()
    const library = await inLibrary()
    await expectListed(library, 'News & weather', 'Sourdough')
    await library.view.findByRole('button', {
      name: collectionNamed('Uncategorized', 2)
    })
    expect(
      library.view.queryByRole('button', { name: collectionNamed('Kitchen') })
    ).toBeNull()
  })

  it('does not import the same pages twice, unless asked to', async () => {
    ;(
      await importFile(BROWSER_FILE, /^Successfully imported 2 bookmarks/)
    ).close()
    const settings = await importFile(
      BROWSER_FILE,
      /^All 2 bookmarks are duplicates and were skipped/
    )
    await user.click(settings.view.getByLabelText('Import duplicate bookmarks'))
    await user.upload(
      settings.element.querySelector<HTMLInputElement>('input[type=file]')!,
      new File([BROWSER_FILE], 'bookmarks.html')
    )
    await press(settings.view, 'Import Bookmarks')
    await expectMessage(/^Successfully imported 2 bookmarks/)
    settings.close()
    const library = await inLibrary()
    await waitFor(() => expect(titles(library)).toHaveLength(4))
  })

  it('says when a file has no bookmarks', async () => {
    const settings = await importFile(
      'hello',
      'No valid bookmarks found in the file'
    )
    settings.close()
    await (await inLibrary()).view.findByText('No bookmarks yet')
  })

  it('keeps nothing of a file that could not be saved, and can try again', async () => {
    sam.trouble('PUT /vault/manifest', { status: 500, body: { error: 'Oops' } })
    const settings = await importFile(BROWSER_FILE, /^Import failed: /)
    await press(settings.view, 'Import Bookmarks')
    await expectMessage(/^Successfully imported 2 bookmarks/)
    settings.close()
    const library = await inLibrary()
    await waitFor(() => expect(titles(library)).toHaveLength(2))
  })
})

it('What is exported can be imported in a new account, with its collections', async () => {
  const library = await createAccount('library', { login })
  await addBookmark(library, {
    title: 'Tom & "Jerry"',
    url: 'https://tom.example/?a=1&b=2'
  })
  await createCollection(library, 'Kitchen')
  await openCollection(library, 'Kitchen')
  await addBookmark(library, { title: 'Sourdough' })
  await createCollection(library, 'Cakes')
  await openCollection(library, 'Cakes')
  await addBookmark(library, { title: 'Brownies' })
  await dragCollection(library, 'Cakes', 'into', 'Kitchen')
  await sam.settle()
  library.close()

  const settings = await openSettings('Export')
  await settings.view.findByText('Ready to export 3 bookmarks')
  await press(settings.view, 'Export Bookmarks')
  await expectMessage('Bookmarks exported successfully')
  const [file] = sam.downloads
  await user.click(
    settings.view.getByLabelText('Export with Collections as folders')
  )
  await press(settings.view, 'Export Bookmarks')
  await waitFor(() => expect(sam.downloads).toHaveLength(2))
  const withoutFolders = await sam.downloads[1].content.text()
  expect(withoutFolders).toContain('Sourdough')
  expect(withoutFolders).not.toContain('Kitchen')
  expect(file.name).toMatch(/^sanctuar-bookmarks-\d{4}-\d\d-\d\d\.html$/)

  const kim = await openBrowser()
  ;(await createAccount('library', { login: `kim-${login}` })).close()
  const imported = await importFile(
    await file.content.text(),
    /^Successfully imported 3 bookmarks, 2 collections/
  )
  imported.close()
  const other = await inLibrary()
  await expectListed(other, 'Tom & "Jerry"', 'Sourdough', 'Brownies')
  await user.click(other.view.getByRole('link', { name: /Jerry/ }))
  expect(kim.opened).toEqual(['https://tom.example/?a=1&b=2'])
  await openCollection(other, 'Cakes')
  await expectList(other, ['Brownies'])
  await openCollection(other, 'Kitchen')
  await expectList(other, ['Sourdough'])
  const kitchen = other.view
    .getByRole('button', { name: collectionNamed('Kitchen') })
    .closest('[draggable]')
  expect(kitchen?.nextElementSibling).toHaveTextContent('Cakes')
  await other.view.findByRole('button', {
    name: collectionNamed('Uncategorized', 1)
  })
})
