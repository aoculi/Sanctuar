import { describe, expect, it } from 'vitest'
import { isInsecureApiUrl } from '@/lib/validation'

describe('isInsecureApiUrl', () => {
  it.each([
    'http://api.example.com',
    'http://192.168.1.20:3500',
    ' HTTP://nas.local ',
    'http://localhost.evil.example',
    'http://127.0.0.1.evil.example'
  ])('warns about %s', (url) => {
    expect(isInsecureApiUrl(url)).toBe(true)
  })

  it.each([
    'https://api.example.com',
    'http://127.0.0.1:3500',
    'http://127.84.17.1:3500',
    'http://localhost:3500',
    'http://[::1]:3500',
    '',
    'http://'
  ])('does not warn about "%s"', (url) => {
    expect(isInsecureApiUrl(url)).toBe(false)
  })
})
