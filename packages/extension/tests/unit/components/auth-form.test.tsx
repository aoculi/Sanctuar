import {
  QueryClient,
  QueryClientProvider,
  useMutation
} from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import AuthForm from '@/components/AuthForm'
import { NavigationProvider } from '@/components/hooks/providers/useNavigationProvider'
import { ToastProvider } from '@/components/hooks/providers/useToastProvider'

const send = vi.fn()
const onSuccess = vi.fn()

function Form({ mode }: { mode: 'login' | 'register' }) {
  const mutation = useMutation({ mutationFn: send, retry: false })
  return (
    <AuthForm
      mode={mode}
      title='Form'
      defaultButtonLabel='Send'
      linkText='Other form'
      onLinkClick={() => {}}
      onSuccess={onSuccess}
      mutation={mutation as never}
      phase='idle'
    />
  )
}

const show = (mode: 'login' | 'register') =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <NavigationProvider initialRoute='/login'>
          <Form mode={mode} />
        </NavigationProvider>
      </ToastProvider>
    </QueryClientProvider>
  )

const login = () => screen.getByLabelText('Email or username')
const password = () => screen.getByLabelText('Password')
const confirmation = () => screen.getByLabelText('Confirm password')

beforeEach(() => {
  send.mockReset()
  onSuccess.mockReset()
})

describe('AuthForm: registration', () => {
  it('does not send passwords that differ, and goes to the second one', async () => {
    const user = userEvent.setup()
    show('register')
    await user.type(login(), 'sam')
    await user.type(password(), 'copper violin marsh')
    await user.type(confirmation(), 'copper violin march{Enter}')

    expect(screen.getByText("The passwords don't match")).toBeInTheDocument()
    expect(confirmation()).toHaveFocus()
    expect(send).not.toHaveBeenCalled()

    await user.clear(confirmation())
    await user.type(confirmation(), 'copper violin marsh{Enter}')
    await waitFor(() => expect(onSuccess).toHaveBeenCalledOnce())
    expect(send.mock.lastCall![0]).toEqual({
      login: 'sam',
      password: 'copper violin marsh'
    })
  })

  it('tells password managers what each field is', () => {
    show('register')
    expect(login()).toHaveAttribute('autocomplete', 'username')
    expect(password()).toHaveAttribute('autocomplete', 'new-password')
    expect(confirmation()).toHaveAttribute('autocomplete', 'new-password')
    expect(screen.getByText(/nobody can reset or recover it/)).toBeVisible()
  })
})

describe('AuthForm: sign-in', () => {
  it('shows why it failed and puts the focus back on the password', async () => {
    const user = userEvent.setup()
    send.mockRejectedValue({
      status: 401,
      message: 'Invalid login or password'
    })
    show('login')
    await user.type(login(), 'sam')
    await user.type(password(), 'wrong{Enter}')
    expect(
      await screen.findByText('Invalid login or password')
    ).toBeInTheDocument()
    await waitFor(() => expect(password()).toHaveFocus())
    expect(password()).toHaveValue('wrong')
  })

  it('can show the password', async () => {
    const user = userEvent.setup()
    show('login')
    expect(password()).toHaveAttribute('autocomplete', 'current-password')
    expect(password()).toHaveAttribute('type', 'password')
    await user.click(screen.getByRole('button', { name: /show password/i }))
    expect(password()).toHaveAttribute('type', 'text')
  })
})
