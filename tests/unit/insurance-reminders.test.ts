/**
 * Tests for getRemindersForWallet and the reminder window logic.
 *
 * Uses vi.useFakeTimers() so the "today" anchor is deterministic, and
 * mocks the cached contract layer so no real RPC calls are made.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { Policy } from '@/lib/contracts/insurance'

// ─── Freeze time ──────────────────────────────────────────────────────────────

// 2025-06-15T00:00:00.000Z — arbitrary stable anchor
const FROZEN_NOW = new Date('2025-06-15T00:00:00.000Z').getTime()

// ─── Mock the cached contract layer ──────────────────────────────────────────

const mockGetActivePolicies = vi.fn<[string], Promise<Policy[]>>()

vi.mock('@/lib/contracts/insurance-cached', () => ({
    getActivePolicies: mockGetActivePolicies,
}))

// ─── Helper: build a Policy with a nextPaymentDate N days from anchor ─────────

function policyDueInDays(daysFromNow: number, overrides: Partial<Policy> = {}): Policy {
    const date = new Date(FROZEN_NOW)
    date.setDate(date.getDate() + daysFromNow)
    return {
        id: `policy-${daysFromNow}`,
        name: `Policy due in ${daysFromNow} days`,
        coverageType: 'health',
        monthlyPremium: 20,
        coverageAmount: 10000,
        active: true,
        nextPaymentDate: date.toISOString(),
        ...overrides,
    }
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('getRemindersForWallet', () => {
    const WALLET = 'GABC123456789012345678901234567890123456789012345678901234'

    beforeEach(() => {
        vi.useFakeTimers()
        vi.setSystemTime(FROZEN_NOW)
        mockGetActivePolicies.mockReset()
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    it('includes policies due today (day 0)', async () => {
        mockGetActivePolicies.mockResolvedValue([policyDueInDays(0)])

        const { getRemindersForWallet } = await import('@/lib/insurance')
        const reminders = await getRemindersForWallet(WALLET)

        expect(reminders).toHaveLength(1)
        expect(reminders[0].policyId).toBe('policy-0')
    })

    it('includes policies overdue (negative days)', async () => {
        mockGetActivePolicies.mockResolvedValue([
            policyDueInDays(-1),
            policyDueInDays(-10),
        ])

        const { getRemindersForWallet } = await import('@/lib/insurance')
        const reminders = await getRemindersForWallet(WALLET)

        expect(reminders).toHaveLength(2)
    })

    it('includes policies due exactly on day 7 (boundary)', async () => {
        mockGetActivePolicies.mockResolvedValue([policyDueInDays(7)])

        const { getRemindersForWallet } = await import('@/lib/insurance')
        const reminders = await getRemindersForWallet(WALLET)

        expect(reminders).toHaveLength(1)
    })

    it('excludes policies due on day 8 (outside window)', async () => {
        mockGetActivePolicies.mockResolvedValue([policyDueInDays(8)])

        const { getRemindersForWallet } = await import('@/lib/insurance')
        const reminders = await getRemindersForWallet(WALLET)

        expect(reminders).toHaveLength(0)
    })

    it('excludes policies due far in the future', async () => {
        mockGetActivePolicies.mockResolvedValue([policyDueInDays(30)])

        const { getRemindersForWallet } = await import('@/lib/insurance')
        const reminders = await getRemindersForWallet(WALLET)

        expect(reminders).toHaveLength(0)
    })

    it('returns only the within-window subset from a mixed list', async () => {
        mockGetActivePolicies.mockResolvedValue([
            policyDueInDays(-3),  // overdue        → included
            policyDueInDays(0),   // today          → included
            policyDueInDays(5),   // 5 days away    → included
            policyDueInDays(7),   // boundary       → included
            policyDueInDays(8),   // just outside   → excluded
            policyDueInDays(30),  // far future     → excluded
        ])

        const { getRemindersForWallet } = await import('@/lib/insurance')
        const reminders = await getRemindersForWallet(WALLET)

        expect(reminders).toHaveLength(4)
    })

    it('returns an empty array when getActivePolicies returns nothing', async () => {
        mockGetActivePolicies.mockResolvedValue([])

        const { getRemindersForWallet } = await import('@/lib/insurance')
        const reminders = await getRemindersForWallet(WALLET)

        expect(reminders).toEqual([])
    })

    it('maps contract Policy fields to InsuranceReminder shape', async () => {
        const policy: Policy = {
            id: 'p-mapped',
            name: 'Life Plan',
            coverageType: 'life',
            monthlyPremium: 55,
            coverageAmount: 500000,
            active: true,
            nextPaymentDate: new Date(FROZEN_NOW).toISOString(),
        }
        mockGetActivePolicies.mockResolvedValue([policy])

        const { getRemindersForWallet } = await import('@/lib/insurance')
        const [reminder] = await getRemindersForWallet(WALLET)

        expect(reminder.policyId).toBe('p-mapped')
        expect(reminder.name).toBe('Life Plan')
        expect(reminder.monthlyPremium).toBe(55)
        expect(reminder.nextPaymentDate).toBe(policy.nextPaymentDate)
    })

    it('propagates errors from getActivePolicies', async () => {
        mockGetActivePolicies.mockRejectedValue(new Error('RPC failure'))

        const { getRemindersForWallet } = await import('@/lib/insurance')
        await expect(getRemindersForWallet(WALLET)).rejects.toThrow('RPC failure')
    })
})

// ─── isWithinReminderWindow unit tests ────────────────────────────────────────

describe('isWithinReminderWindow', () => {
    beforeEach(() => {
        vi.useFakeTimers()
        vi.setSystemTime(FROZEN_NOW)
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    it('returns true for a date in the past', async () => {
        const { isWithinReminderWindow } = await import('@/lib/insurance')
        const past = new Date(FROZEN_NOW - 86400 * 1000).toISOString()
        expect(isWithinReminderWindow(past)).toBe(true)
    })

    it('returns true for today', async () => {
        const { isWithinReminderWindow } = await import('@/lib/insurance')
        expect(isWithinReminderWindow(new Date(FROZEN_NOW).toISOString())).toBe(true)
    })

    it('returns true for exactly 7 days from now', async () => {
        const { isWithinReminderWindow } = await import('@/lib/insurance')
        const d = new Date(FROZEN_NOW)
        d.setDate(d.getDate() + 7)
        expect(isWithinReminderWindow(d.toISOString())).toBe(true)
    })

    it('returns false for 8 days from now', async () => {
        const { isWithinReminderWindow } = await import('@/lib/insurance')
        const d = new Date(FROZEN_NOW)
        d.setDate(d.getDate() + 8)
        expect(isWithinReminderWindow(d.toISOString())).toBe(false)
    })
})
