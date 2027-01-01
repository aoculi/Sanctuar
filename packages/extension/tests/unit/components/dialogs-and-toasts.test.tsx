import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  ConfirmProvider,
  useConfirm
} from '@/components/hooks/providers/useConfirmProvider'
import {
  ToastProvider,
  useToast
} from '@/components/hooks/providers/useToastProvider'
import Toaster from '@/components/ui/Toaster'

const answers = vi.fn()

function Page() {
  const toast = useToast()
  const confirm = useConfirm()
  return (
    <>
      <button onClick={() => toast.success('Saved')}>save</button>
      <button onClick={() => toast.error('Not saved')}>fail</button>
      <button
        onClick={async () =>
          answers(
            await confirm({ title: 'Delete it?', confirmLabel: 'Delete' })
          )
        }
      >
        ask
      </button>
    </>
  )
}

const show = () =>
  render(
    <ToastProvider>
      <ConfirmProvider>
        <Page />
      </ConfirmProvider>
      <Toaster />
    </ToastProvider>
  )

afterEach(() => vi.useRealTimers())

describe('toasts', () => {
  it('announces errors as alerts and successes politely', async () => {
    const user = userEvent.setup()
    show()
    await user.click(screen.getByText('save'))
    expect(screen.getByText('Saved').closest('[role=status]')).not.toBeNull()

    await user.click(screen.getByText('fail'))
    expect(screen.getByText('Not saved').closest('[role=alert]')).not.toBeNull()
  })

  it('can be closed', async () => {
    const user = userEvent.setup()
    show()
    await user.click(screen.getByText('fail'))
    await user.click(screen.getByRole('button', { name: /close|dismiss/i }))
    expect(screen.queryByText('Not saved')).toBeNull()
  })

  it('goes away by itself', () => {
    vi.useFakeTimers()
    show()
    act(() => screen.getByText('save').click())
    expect(screen.getByText('Saved')).toBeInTheDocument()
    act(() => vi.advanceTimersByTime(60_000))
    expect(screen.queryByText('Saved')).toBeNull()
  })
})

describe('confirm', () => {
  it.each([
    ['Delete', true],
    ['Cancel', false]
  ])('%s answers %s and gives the focus back', async (name, answer) => {
    const user = userEvent.setup()
    show()
    await user.click(screen.getByText('ask'))
    await user.click(screen.getByRole('button', { name }))
    expect(answers).toHaveBeenLastCalledWith(answer)
    await vi.waitFor(() => expect(screen.getByText('ask')).toHaveFocus())
  })

  it('Escape is a no', async () => {
    const user = userEvent.setup()
    show()
    await user.click(screen.getByText('ask'))
    await user.keyboard('{Escape}')
    expect(answers).toHaveBeenLastCalledWith(false)
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
