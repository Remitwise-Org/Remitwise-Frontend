import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as StellarSdk from '@stellar/stellar-sdk'
import {
    buildCreatePolicyTx,
    buildPayPremiumTx,
    buildDeactivatePolicyTx,
    getActivePolicies,
    getPolicy,
    getTotalMonthlyPremium,
    InsuranceSimulationError,
} from './insurance'

// ─── Stable singleton mock objects ────────────────────────────────────────────

const mockGetAccount = vi.fn()
const mockSimulateTransaction = vi.fn()

vi.mock('@/lib/soroban/client', () => ({
    getServer: () => ({
        getAccount: mockGetAccount,
        simulateTransaction: mockSimulateTransaction,
    }),
}))

const INSURANCE_CONTRACT_ID = 'CCV2XK5LVOV2XK5LVOV2XK5LVOV2XK5LVOV2XK5LVOV2XK5LVOV2XMCW'

vi.mock('./network-resolution', () => ({
    getSorobanNetworkPassphrase: () => StellarSdk.Networks.TESTNET,
    resolveContractId: (name: string) => {
        if (name === 'INSURANCE') return INSURANCE_CONTRACT_ID
        throw new Error(`Missing contract ID for ${name}`)
    },
}))

// ─── Helpers ──────────────────────────────────────────────────────────────────

const SIM_SOURCE = 'GCKK3OY6NNKYX2WCHUKHOKSAZJVKTZNHMLXR4DPOEXXFHC4AJOM5LZLQ'

function makeMockAccount(accountId: string = SIM_SOURCE, sequence: string = '41') {
    return new StellarSdk.Account(accountId, sequence)
}

function makeSimulationSuccess(retval: StellarSdk.xdr.ScVal = StellarSdk.nativeToScVal(null)) {
    return {
        _parsed: true,
        id: 'sim-1',
        latestLedger: 12345,
        events: [],
        minResourceFee: '1000',
        cost: { cpuInsns: '1000', memBytes: '100' },
        transactionData: new StellarSdk.SorobanDataBuilder(),
        result: {
            auth: [],
            retval,
        },
    }
}

function prepareSimSuccess(retval: unknown) {
    mockGetAccount.mockResolvedValue(makeMockAccount())
    mockSimulateTransaction.mockResolvedValue(
        makeSimulationSuccess(StellarSdk.nativeToScVal(retval))
    )
}

function prepareWriteSimSuccess(caller: string, sequence: string = '41') {
    mockGetAccount.mockResolvedValue(makeMockAccount(caller, sequence))
    mockSimulateTransaction.mockResolvedValue(makeSimulationSuccess())
}

function prepareSimError(msg: string) {
    mockGetAccount.mockResolvedValue(makeMockAccount())
    mockSimulateTransaction.mockResolvedValue({
        id: 'sim-err',
        latestLedger: 12345,
        events: [],
        error: msg,
    })
}

function prepareRpcDown() {
    mockGetAccount.mockRejectedValue(new Error('RPC timeout'))
}

function decodeSingleContractCall(xdrStr: string) {
    const tx = new StellarSdk.Transaction(xdrStr, StellarSdk.Networks.TESTNET)
    expect(tx.operations).toHaveLength(1)
    const op = tx.operations[0]
    expect(op.type).toBe('invokeHostFunction')
    if (op.type !== 'invokeHostFunction') {
        throw new Error(`Expected invokeHostFunction, got ${op.type}`)
    }
    const invokeOp = op.func.invokeContract()
    const contractId = StellarSdk.Address.fromScAddress(invokeOp.contractAddress()).toString()
    const method = invokeOp.functionName().toString()
    const args = invokeOp.args()
    return { tx, contractId, method, args }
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
        it('builds, simulates, and assembles a create_policy invocation with typed args and non-zero sequence', async () => {
            prepareWriteSimSuccess(validPublicKey, '41')

            const xdrStr = await buildCreatePolicyTx(
                validPublicKey,
                'Health Insurance',
                'Health',
                100.5,
                50000
            )

            expect(typeof xdrStr).toBe('string')
            expect(xdrStr.length).toBeGreaterThan(0)
            expect(mockGetAccount).toHaveBeenCalledWith(validPublicKey)
            expect(mockSimulateTransaction).toHaveBeenCalledTimes(1)

            const { tx, contractId, method, args } = decodeSingleContractCall(xdrStr)
            expect(tx.sequence).toBe('42')
            expect(BigInt(tx.sequence)).toBeGreaterThan(0n)
            expect(contractId).toBe(INSURANCE_CONTRACT_ID)
            expect(method).toBe('create_policy')
            expect(args).toHaveLength(5)

            expect(args[0].switch().name).toBe('scvAddress')
            expect(StellarSdk.scValToNative(args[0])).toBe(validPublicKey)

            expect(args[1].switch().name).toBe('scvString')
            expect(StellarSdk.scValToNative(args[1])).toBe('Health Insurance')

            expect(args[2].switch().name).toBe('scvSymbol')
            expect(StellarSdk.scValToNative(args[2])).toBe('health')

            expect(args[3].switch().name).toBe('scvI128')
            expect(StellarSdk.scValToNative(args[3])).toBe(1_005_000_000n)

            expect(args[4].switch().name).toBe('scvI128')
            expect(StellarSdk.scValToNative(args[4])).toBe(500_000_000_000n)
        })

        it('throws InsuranceSimulationError (502) when simulation returns an error', async () => {
            mockGetAccount.mockResolvedValue(makeMockAccount(validPublicKey, '10'))
            mockSimulateTransaction.mockResolvedValue({
                id: 'sim-err',
                latestLedger: 12345,
                events: [],
                error: 'HostError: simulation boom',
            })

            await expect(
                buildCreatePolicyTx(validPublicKey, 'Health Plan', 'Health', 25, 1000)
            ).rejects.toMatchObject({
                name: 'InsuranceSimulationError',
                status: 502,
                httpStatus: 502,
                code: 'SIMULATION_FAILED',
            })
        })

        it('throws InsuranceSimulationError (502) when simulateTransaction rejects', async () => {
            mockGetAccount.mockResolvedValue(makeMockAccount(validPublicKey, '10'))
            mockSimulateTransaction.mockRejectedValue(new Error('RPC unreachable'))

            await expect(
                buildCreatePolicyTx(validPublicKey, 'Health Plan', 'Health', 25, 1000)
            ).rejects.toBeInstanceOf(InsuranceSimulationError)
        })

        it('throws for invalid owner public key', async () => {
            await expect(
                buildCreatePolicyTx('invalid-key', 'Health', 'Health', 100, 5000)
            ).rejects.toThrow('invalid-owner')
        })

        it('throws for invalid name', async () => {
            await expect(
                buildCreatePolicyTx(validPublicKey, '', 'Health', 100, 5000)
            ).rejects.toThrow('invalid-name')
        })

        it('throws for empty coverage type', async () => {
            await expect(
                buildCreatePolicyTx(validPublicKey, 'Health', '', 100, 5000)
            ).rejects.toThrow('invalid-coverageType')
        })

        it('throws for coverage type outside shared enum', async () => {
            await expect(
                buildCreatePolicyTx(validPublicKey, 'Health', 'Medical', 100, 5000)
            ).rejects.toThrow('invalid-coverageType')
        })

        it('throws for negative or zero premium', async () => {
            await expect(
                buildCreatePolicyTx(validPublicKey, 'Health', 'Health', -10, 5000)
            ).rejects.toThrow('invalid-monthlyPremium')
            await expect(
                buildCreatePolicyTx(validPublicKey, 'Health', 'Health', 0, 5000)
            ).rejects.toThrow('invalid-monthlyPremium')
        })

        it('throws for negative or zero coverage amount', async () => {
            await expect(
                buildCreatePolicyTx(validPublicKey, 'Health', 'Health', 100, -5000)
            ).rejects.toThrow('invalid-coverageAmount')
            await expect(
                buildCreatePolicyTx(validPublicKey, 'Health', 'Health', 100, 0)
            ).rejects.toThrow('invalid-coverageAmount')
        })
    })

    describe('buildPayPremiumTx', () => {
        it('builds, simulates, and assembles a pay_premium invocation with typed args and non-zero sequence', async () => {
            prepareWriteSimSuccess(validPublicKey, '7')

            const xdrStr = await buildPayPremiumTx(validPublicKey, 'policy-123')
            expect(mockGetAccount).toHaveBeenCalledWith(validPublicKey)
            expect(mockSimulateTransaction).toHaveBeenCalledTimes(1)

            const { tx, contractId, method, args } = decodeSingleContractCall(xdrStr)
            expect(tx.sequence).toBe('8')
            expect(BigInt(tx.sequence)).toBeGreaterThan(0n)
            expect(contractId).toBe(INSURANCE_CONTRACT_ID)
            expect(method).toBe('pay_premium')
            expect(args).toHaveLength(2)

            expect(args[0].switch().name).toBe('scvAddress')
            expect(StellarSdk.scValToNative(args[0])).toBe(validPublicKey)

            expect(args[1].switch().name).toBe('scvString')
            expect(StellarSdk.scValToNative(args[1])).toBe('policy-123')
        })

        it('throws InsuranceSimulationError when simulation fails', async () => {
            mockGetAccount.mockResolvedValue(makeMockAccount(validPublicKey, '7'))
            mockSimulateTransaction.mockResolvedValue({
                id: 'sim-err',
                latestLedger: 12345,
                events: [],
                error: 'insufficient balance',
            })

            await expect(buildPayPremiumTx(validPublicKey, 'policy-123')).rejects.toBeInstanceOf(
                InsuranceSimulationError
            )
        })

        it('throws for invalid caller', async () => {
            await expect(buildPayPremiumTx('invalid', 'policy-123')).rejects.toThrow('invalid-caller')
        })

        it('throws for missing policyId', async () => {
            await expect(buildPayPremiumTx(validPublicKey, '')).rejects.toThrow('invalid-policyId')
        })
    })

    describe('buildDeactivatePolicyTx', () => {
        it('builds, simulates, and assembles a deactivate_policy invocation with typed args and non-zero sequence', async () => {
            prepareWriteSimSuccess(validPublicKey, '99')

            const xdrStr = await buildDeactivatePolicyTx(validPublicKey, 'policy-456')
            expect(mockGetAccount).toHaveBeenCalledWith(validPublicKey)
            expect(mockSimulateTransaction).toHaveBeenCalledTimes(1)

            const { tx, contractId, method, args } = decodeSingleContractCall(xdrStr)
            expect(tx.sequence).toBe('100')
            expect(BigInt(tx.sequence)).toBeGreaterThan(0n)
            expect(contractId).toBe(INSURANCE_CONTRACT_ID)
            expect(method).toBe('deactivate_policy')
            expect(args).toHaveLength(2)

            expect(args[0].switch().name).toBe('scvAddress')
            expect(StellarSdk.scValToNative(args[0])).toBe(validPublicKey)

            expect(args[1].switch().name).toBe('scvString')
            expect(StellarSdk.scValToNative(args[1])).toBe('policy-456')
        })

        it('throws InsuranceSimulationError when simulation fails', async () => {
            mockGetAccount.mockResolvedValue(makeMockAccount(validPublicKey, '99'))
            mockSimulateTransaction.mockResolvedValue({
                id: 'sim-err',
                latestLedger: 12345,
                events: [],
                error: 'active claim in progress',
            })

            await expect(
                buildDeactivatePolicyTx(validPublicKey, 'policy-456')
            ).rejects.toBeInstanceOf(InsuranceSimulationError)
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
