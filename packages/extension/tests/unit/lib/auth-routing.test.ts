import { describe, expect, it } from 'vitest'
import {
  isAuthRoute,
  isPublicRoute,
  resolveAuthRoute
} from '@/lib/authRouting'

describe('authRouting', () => {
  describe('isPublicRoute / isAuthRoute', () => {
    it('treats login, register, settings, pin-unlock as public', () => {
      expect(isPublicRoute('/login')).toBe(true)
      expect(isPublicRoute('/pin-unlock')).toBe(true)
      expect(isPublicRoute('/bookmark')).toBe(false)
    })

    it('treats only login and register as auth routes', () => {
      expect(isAuthRoute('/login')).toBe(true)
      expect(isAuthRoute('/pin-unlock')).toBe(false)
    })
  })

  describe('resolveAuthRoute', () => {
    const userId = 'u_alice'

    it('sends unauthenticated users on protected routes to login', () => {
      expect(
        resolveAuthRoute({
          isAuthenticated: false,
          unlockState: 'not-authenticated',
          canUnlockWithPin: false,
          currentRoute: '/bookmark',
          initialUserId: null,
          sessionUserId: null
        })
      ).toEqual({ type: 'navigate', route: '/login' })
    })

    it('leaves unauthenticated users on login', () => {
      expect(
        resolveAuthRoute({
          isAuthenticated: false,
          unlockState: 'not-authenticated',
          canUnlockWithPin: false,
          currentRoute: '/login',
          initialUserId: null,
          sessionUserId: null
        }).type
      ).toBe('stay')
    })

    it('sends locked users with PIN to pin-unlock on cold start', () => {
      expect(
        resolveAuthRoute({
          isAuthenticated: true,
          unlockState: 'locked',
          canUnlockWithPin: true,
          currentRoute: '/login',
          initialUserId: userId,
          sessionUserId: userId
        })
      ).toEqual({ type: 'navigate', route: '/pin-unlock' })
    })

    it('stays on login during in-flight login before keystore exists', () => {
      expect(
        resolveAuthRoute({
          isAuthenticated: true,
          unlockState: 'locked',
          canUnlockWithPin: false,
          currentRoute: '/login',
          initialUserId: null,
          sessionUserId: userId
        }).type
      ).toBe('stay')
    })

    it('sends locked users without PIN to login', () => {
      expect(
        resolveAuthRoute({
          isAuthenticated: true,
          unlockState: 'locked',
          canUnlockWithPin: false,
          currentRoute: '/bookmark',
          initialUserId: userId,
          sessionUserId: userId
        })
      ).toEqual({ type: 'navigate', route: '/login' })
    })

    it('sends unlocked returning users away from login to bookmark', () => {
      expect(
        resolveAuthRoute({
          isAuthenticated: true,
          unlockState: 'unlocked',
          canUnlockWithPin: false,
          currentRoute: '/login',
          initialUserId: userId,
          sessionUserId: userId
        })
      ).toEqual({ type: 'navigate', route: '/bookmark' })
    })

    it('does not redirect fresh login away from login before initial user is captured', () => {
      expect(
        resolveAuthRoute({
          isAuthenticated: true,
          unlockState: 'unlocked',
          canUnlockWithPin: false,
          currentRoute: '/login',
          initialUserId: null,
          sessionUserId: userId
        }).type
      ).toBe('stay')
    })
  })
})
