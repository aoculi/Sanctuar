import { describe, expect, it } from 'vitest'

import { getPasswordStrength, validateRegistration } from '@/lib/registration'

const input = (
  password: string,
  confirmPassword = password,
  login = 'sam'
) => ({
  login,
  password,
  confirmPassword
})

describe('validateRegistration', () => {
  it('accepts 8 to 128 characters, like the API', () => {
    expect(validateRegistration(input('a'.repeat(8)))).toEqual({})
    expect(validateRegistration(input('a'.repeat(128)))).toEqual({})
    expect(validateRegistration(input('a'.repeat(7))).password).toMatch(/8/)
    expect(validateRegistration(input('a'.repeat(129))).password).toMatch(/128/)
  })

  it('asks for the same password twice', () => {
    expect(validateRegistration(input('long enough', '')).confirmPassword).toBe(
      'Type the password again'
    )
    expect(
      validateRegistration(input('long enough', 'long enouhg')).confirmPassword
    ).toBe("The passwords don't match")
  })

  it('checks the login without the spaces around it', () => {
    expect(
      validateRegistration(input('long enough', undefined, '  ')).login
    ).toBeDefined()
    expect(
      validateRegistration(input('long enough', undefined, ' ab ')).login
    ).toBeDefined()
  })

  it('refuses a password of spaces only', () => {
    expect(validateRegistration(input(' '.repeat(10))).password).toBeDefined()
  })
})

describe('getPasswordStrength', () => {
  const label = (password: string, login?: string) =>
    getPasswordStrength(password, login)?.label

  it('says nothing for an empty field', () => {
    expect(getPasswordStrength('')).toBeNull()
  })

  it.each(['short1!', 'password123', 'aaaaaaaaaaaaaaaa', 'Azerty1234'])(
    'finds %s weak',
    (password) => expect(label(password)).toBe('Weak')
  )

  it('does not count the login', () => {
    expect(label('samantha-samantha1', 'samantha@mail.test')).toBe('Weak')
  })

  it('finds a long random password or phrase strong', () => {
    expect(label('k9$Vt2!mQz7#Lp4x')).toBe('Strong')
    expect(label('copper violin marsh tuesday lantern')).toBe('Strong')
  })
})
