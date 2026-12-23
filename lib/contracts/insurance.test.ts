import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
    buildCreatePolicyTx,
    buildPayPremiumTx,
    buildDeactivatePolicyTx,
    getActivePolicies,
    getPolicy,
    getTotalMonthlyPremium,
} from './insurance'
import * as StellarSdk from '@stellar/stellar-sdk'

// ─── Stable singleton mock objects ────────────────────────────────────────────
// vitest's hoisted module factory runs once; we keep mutable refs that each
// test can reconfigure without re-importing the module under test.

const mockGetAccount = vi.fn()
const mockSimulateTransaction = vi.fn()

vi.mock('@stellar/stellar-sdk/lib/soroban', () => {
    function MockServer() {
        return { getAccount: mockGetAccount, simulateTransaction: mockSimulateTransaction }
    }
    return { Server: MockServer }
})

vi.mock('./network-resolution', () => ({
    getSorobanNetworkPassphrase: () => StellarSdk.Networks.TESTNET,
    resolveContractId: (name: string) => {
        if (name === 'INSURANCE') return 'CCV2XK5LVOV2XK5LVOV2XK5LVOV2XK5LVOV2XK5LVOV2XK5LVOV2XMCW'
        throw new Error(`Missing contract ID for ${name}`)
    },
}))

vi.spyOn(StellarSdk.Horizon.Server.prototype, 'loadAccount').mockImplementation(async (accountId: string) => {
    if (accountId.startsWith('G')) return { sequence: '123' } as any
    throw new Error('invalid-account')
})

// ─── Helpers ──────────────────────────────────────────────────────────────────

const SIM_SOURCE = 'GCKK3OY6NNKYX2WCHUKHOKSAZJVKTZNHMLXR4DPOEXXFHC4AJOM5LZLQ'

// Duck-type Account object that TransactionBuilder.build() accepts.
function makeMockAccount() {
    let seq = BigInt(0)
    return {
        accountId: () => SIM_SOURCE,
        sequenceNumber: () => seq.toString(),
        incrementSequenceNumber: () => { seq += BigInt(1) },
    }
}

function prepareSimSuccess(retval: unknown) {
    mockGetAccount.mockResolvedValue(makeMockAccount())
    mockSimulateTransaction.mockResolvedValue({
        result: { retval: StellarSdk.nativeToScVal(retval) },
    })
}

function prepareSimError(msg: string) {
    mockGetAccount.mockResolvedValue(makeMockAccount())
    mockSimulateTransaction.mockResolvedValue({ error: msg })
}

function prepareRpcDown() {
    mockGetAccount.mockRejectedValue(new Error('RPC timeout'))
}

// ─── Raw policy as returned by scValToNative ──────────────────────────────────
// monthly_premium / coverage_amount in stroops (1 XLM = 10_000_000 stroops)
// next_payment_date as a Unix timestamp in seconds

const RAW_POLICY = {
    id: 'policy-abc',
    name: 'Basic Health',
    coverage_type: 'health',
    monthly_premium: BigInt(1_000_000_000), // 100 XLM
    coverage_amount: BigInt(100_000_000_000), // 10 000 XLM
    active: true,
    next_payment_date: BigInt(Math.floor(Date.now() / 1000) + 30 * 86400),
}

// ─── Main test suite ──────────────────────────────────────────────────────────

describe('insurance helper', () => {
    let validPublicKey: string

    beforeEach(() => {
        vi.resetAllMocks()
        validPublicKey = StellarSdk.Keypair.random().publicKey()
    })

    // ─── Transaction builders ────────────────────────────────────────────

    describe('buildCreatePolicyTx', () => {
        it('returns a valid XDR for creating a policy', async () => {
            const xdrStr = await buildCreatePolicyTx(validPublicKey, 'Health Insurance', 'Medical', 100, 50000)
            expect(typeof xdrStr).toBe('string')
            expect(xdrStr.length).toBeGreaterThan(0)

            const tx = new StellarSdk.Transaction(xdrStr, StellarSdk.Networks.TESTNET)
            expect(tx.operations).toHaveLength(4)
        })

        it('throws for invalid owner public key', async () => {
            await expect(
                buildCreatePolicyTx('invalid-key', 'Health', 'Medical', 100, 5000)
            ).rejects.toThrow('invalid-owner')
        })

        it('throws for invalid name', async () => {
            await expect(
                buildCreatePolicyTx(validPublicKey, '', 'Medical', 100, 5000)
            ).rejects.toThrow('invalid-name')
        })

        it('throws for invalid coverage type', async () => {
            await expect(
                buildCreatePolicyTx(validPublicKey, 'Health', '', 100, 5000)
            ).rejects.toThrow('invalid-coverageType')
        })

        it('throws for negative premium', async () => {
            await expect(
                buildCreatePolicyTx(validPublicKey, 'Health', 'Medical', -10, 5000)
            ).rejects.toThrow('invalid-monthlyPremium')
        })

        it('throws for negative coverage amount', async () => {
            await expect(
                buildCreatePolicyTx(validPublicKey, 'Health', 'Medical', 100, -5000)
            ).rejects.toThrow('invalid-coverageAmount')
        })
    })

    describe('buildPayPremiumTx', () => {
        it('returns a valid XDR', async () => {
            const xdrStr = await buildPayPremiumTx(validPublicKey, 'policy-123')
            const tx = new StellarSdk.Transaction(xdrStr, StellarSdk.Networks.TESTNET)
            expect(tx.operations).toHaveLength(1)
        })

        it('throws for invalid caller', async () => {
            await expect(buildPayPremiumTx('invalid', 'policy-123')).rejects.toThrow('invalid-caller')
        })

        it('throws for missing policyId', async () => {
            await expect(buildPayPremiumTx(validPublicKey, '')).rejects.toThrow('invalid-policyId')
        })
    })

    describe('buildDeactivatePolicyTx', () => {
        it('returns a valid XDR', async () => {
            const xdrStr = await buildDeactivatePolicyTx(validPublicKey, 'policy-456')
            const tx = new StellarSdk.Transaction(xdrStr, StellarSdk.Networks.TESTNET)
            expect(tx.operations).toHaveLength(1)
        })

        it('throws for invalid caller', async () => {
            await expect(buildDeactivatePolicyTx('invalid', 'policy-123')).rejects.toThrow('invalid-caller')
        })

        it('throws for missing policyId', async () => {
            await expect(buildDeactivatePolicyTx(validPublicKey, '')).rejects.toThrow('invalid-policyId')
        })
    })

    // ─── Read functions ──────────────────────────────────────────────────

    describe('getActivePolicies', () => {
        it('decodes simulation response into typed Policy objects', async () => {
            prepareSimSuccess([RAW_POLICY])

            const policies = await getActivePolicies(validPublicKey)

            expect(policies).toHaveLength(1)
            const p = policies[0]
            expect(p.id).toBe('policy-abc')
            expect(p.name).toBe('Basic Health')
            expect(p.coverageType).toBe('health')
            expect(p.monthlyPremium).toBe(100)   // 1_000_000_000 stroops / 10_000_000
            expect(p.coverageAmount).toBe(10000) // 100_000_000_000 stroops / 10_000_000
            expect(p.active).toBe(true)
            expect(typeof p.nextPaymentDate).toBe('string')
            expect(new Date(p.nextPaymentDate).getTime()).toBeGreaterThan(Date.now())
        })

        it('returns an empty array when the contract returns an empty list', async () => {
            prepareSimSuccess([])
            const policies = await getActivePolicies(validPublicKey)
            expect(policies).toEqual([])
        })

        it('propagates RPC errors', async () => {
            prepareRpcDown()
            await expect(getActivePolicies(validPublicKey)).rejects.toThrow('RPC timeout')
        })

        it('throws INVALID_ADDRESS for a bad public key', async () => {
            await expect(getActivePolicies('bad-key')).rejects.toThrow('INVALID_ADDRESS')
        })
    })

    describe('getPolicy', () => {
        it('decodes a single policy from the contract', async () => {
            prepareSimSuccess(RAW_POLICY)
            const policy = await getPolicy('policy-abc')
            expect(policy.id).toBe('policy-abc')
            expect(policy.monthlyPremium).toBe(100)
            expect(policy.coverageAmount).toBe(10000)
        })

        it('throws NOT_FOUND when the simulation signals an error', async () => {
            prepareSimError('contract panic: not found')
            await expect(getPolicy('ghost-id')).rejects.toMatchObject({ code: 'NOT_FOUND' })
        })

        it('throws for missing policyId', async () => {
            await expect(getPolicy('')).rejects.toThrow('invalid-policyId')
        })
    })

    describe('getTotalMonthlyPremium', () => {
        it('sums monthly premiums from active policies', async () => {
            prepareSimSuccess([
                { ...RAW_POLICY, monthly_premium: BigInt(1_000_000_000) }, // 100 XLM
                { ...RAW_POLICY, id: 'p2', monthly_premium: BigInt(500_000_000) }, // 50 XLM
            ])

            const total = await getTotalMonthlyPremium(validPublicKey)
            expect(total).toBe(150)
        })

        it('returns 0 when there are no policies', async () => {
            prepareSimSuccess([])
            const total = await getTotalMonthlyPremium(validPublicKey)
            expect(total).toBe(0)
        })
    })
})

// ─── Contract not configured — isolated describe so vi.resetModules() doesn't
//     affect the main suite above.
// ─────────────────────────────────────────────────────────────────────────────

describe('getActivePolicies — contract not configured', () => {
    it('returns an empty array when INSURANCE_CONTRACT_ID is missing', async () => {
        vi.resetModules()
        vi.doMock('./network-resolution', () => ({
            getSorobanNetworkPassphrase: () => StellarSdk.Networks.TESTNET,
            resolveContractId: () => { throw new Error('Missing contract ID') },
        }))

        const { getActivePolicies: fn } = await import('./insurance')
        const pk = StellarSdk.Keypair.random().publicKey()
        const policies = await fn(pk)
        expect(policies).toEqual([])
    })
})

describe('getPolicy — contract not configured', () => {
    it('throws NOT_FOUND when INSURANCE_CONTRACT_ID is missing', async () => {
        vi.resetModules()
        vi.doMock('./network-resolution', () => ({
            getSorobanNetworkPassphrase: () => StellarSdk.Networks.TESTNET,
            resolveContractId: () => { throw new Error('Missing contract ID') },
        }))

        const { getPolicy: fn } = await import('./insurance')
        await expect(fn('any-id')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    })
})
