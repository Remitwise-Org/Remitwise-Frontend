import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
    buildCreateBillTx,
    buildPayBillTx,
    buildCancelBillTx,
    getAllBills,
    getBill,
    getTotalUnpaid,
    getUnpaidBills,
    nextDueDateFromNow,
    validateDueDateNotPast,
} from './bill-payments'
import * as StellarSdk from '@stellar/stellar-sdk'
import { clearCache } from '@/lib/cache/contract-cache'

const sorobanMocks = vi.hoisted(() => ({
    getServer: vi.fn(),
    getNetworkPassphrase: vi.fn(),
    simulateTransaction: vi.fn(),
}))

vi.mock('@/lib/soroban/client', () => ({
    getServer: sorobanMocks.getServer,
    getNetworkPassphrase: sorobanMocks.getNetworkPassphrase,
}))

const originalContractEnv = {
    network: process.env.SOROBAN_NETWORK,
    contractId: process.env.BILL_PAYMENTS_CONTRACT_ID,
    testnetContractId: process.env.BILL_PAYMENTS_CONTRACT_ID_TESTNET,
    contractIdsJson: process.env.CONTRACT_IDS_JSON,
}

const { getAccount, simulateTransaction } = vi.hoisted(() => ({
    getAccount: vi.fn(),
    simulateTransaction: vi.fn(),
}))

vi.mock('@/lib/soroban/client', () => ({
    getServer: () => ({ getAccount, simulateTransaction }),
}))

describe('bill-payments helper', () => {
    let validPublicKey: string
    const contractId = StellarSdk.StrKey.encodeContract(Buffer.alloc(32, 1))

    function decodeInvocation(xdr: string) {
        const transaction = new StellarSdk.Transaction(xdr, StellarSdk.Networks.TESTNET)
        const envelope = StellarSdk.xdr.TransactionEnvelope.fromXDR(xdr, 'base64')
        const operations = envelope.v1().tx().operations()
        expect(operations).toHaveLength(1)
        expect(operations[0].body().switch()).toBe(
            StellarSdk.xdr.OperationType.invokeHostFunction
        )
        const invocation = operations[0]
            .body()
            .invokeHostFunctionOp()
            .hostFunction()
            .invokeContract()
        return {
            transaction,
            invocation,
            args: invocation.args().map(StellarSdk.scValToNative),
        }
    }

    beforeEach(() => {
        vi.clearAllMocks()
        clearCache()
        vi.useFakeTimers()
        vi.stubEnv('BILL_PAYMENTS_CONTRACT_ID', contractId)
        vi.stubEnv('SOROBAN_NETWORK', 'testnet')
        // Fixed "now": 2026-07-27T12:00:00.000Z
        vi.setSystemTime(new Date('2026-07-27T12:00:00.000Z'))
        validPublicKey = StellarSdk.Keypair.random().publicKey()
        getAccount.mockImplementation(
            async (accountId: string) => new StellarSdk.Account(accountId, '123')
        )
        simulateTransaction.mockResolvedValue({})
        vi.spyOn(StellarSdk.SorobanRpc, 'assembleTransaction').mockImplementation(
            (transaction) =>
                ({ build: () => transaction }) as ReturnType<
                    typeof StellarSdk.SorobanRpc.assembleTransaction
                >
        )
    })

    afterEach(() => {
        vi.useRealTimers()
        vi.restoreAllMocks()
        vi.unstubAllEnvs()
    })

    describe('buildCreateBillTx', () => {
        it('returns a valid XDR for a one-time bill', async () => {
            const owner = validPublicKey
            const name = 'Electric Bill'
            const amount = 50
            const dueDate = new Date(Date.now() + 86400000).toISOString() // tomorrow
            const recurring = false

            const xdr = await buildCreateBillTx(owner, name, amount, dueDate, recurring)
            expect(typeof xdr).toBe('string')
            expect(xdr.length).toBeGreaterThan(0)

            const { transaction, invocation, args } = decodeInvocation(xdr)
            expect(transaction.sequence).toBe('124')
            expect(invocation.functionName().toString()).toBe('create_bill')
            expect(invocation.contractAddress().contractId().toString()).toBe(contractId)
            expect(args).toEqual([
                owner,
                name,
                500000000n,
                BigInt(Math.floor(Date.parse(dueDate) / 1000)),
                false,
                0,
            ])
            expect(getAccount).toHaveBeenCalledWith(owner)
            expect(simulateTransaction).toHaveBeenCalledOnce()
            expect(StellarSdk.SorobanRpc.assembleTransaction).toHaveBeenCalledOnce()
        })

        it('returns a valid XDR for a recurring bill', async () => {
            const owner = validPublicKey
            const name = 'Internet Bill'
            const amount = 80
            const dueDate = new Date(Date.now() + 86400000).toISOString()
            const recurring = true
            const frequencyDays = 30

            const xdr = await buildCreateBillTx(owner, name, amount, dueDate, recurring, frequencyDays)
            expect(typeof xdr).toBe('string')

            const { invocation, args } = decodeInvocation(xdr)
            expect(invocation.functionName().toString()).toBe('create_bill')
            expect(args).toEqual([
                owner,
                name,
                800000000n,
                BigInt(Math.floor(Date.parse(dueDate) / 1000)),
                true,
                frequencyDays,
            ])
        })

        it('throws error for invalid owner public key', async () => {
            await expect(
                buildCreateBillTx('invalid-key', 'Bill', 50, new Date().toISOString(), false)
            ).rejects.toThrow('invalid-owner')
        })

        it('throws error for invalid amount', async () => {
            await expect(
                buildCreateBillTx(validPublicKey, 'Bill', -10, new Date().toISOString(), false)
            ).rejects.toThrow('invalid-amount')
        })

        it('throws error for invalid frequency', async () => {
            await expect(
                buildCreateBillTx(validPublicKey, 'Bill', 50, new Date().toISOString(), true, -5)
            ).rejects.toThrow('invalid-frequency')
        })

        it('throws error for invalid due date', async () => {
            await expect(
                buildCreateBillTx(validPublicKey, 'Bill', 50, 'not-a-date', false)
            ).rejects.toThrow('invalid-dueDate')
        })
    })

    // ─── Due-date validation: validateDueDateNotPast ──────────────────────────

    describe('validateDueDateNotPast', () => {
        // Case 1: numeric zero string — parses to epoch 1970, must be rejected
        it('rejects the string "0" (Unix epoch zero)', () => {
            expect(() => validateDueDateNotPast('0')).toThrow('dueDate-in-past')
        })

        // Case 2: explicit epoch ISO string
        it('rejects "1970-01-01T00:00:00.000Z" (epoch zero as ISO)', () => {
            expect(() => validateDueDateNotPast('1970-01-01T00:00:00.000Z')).toThrow('dueDate-in-past')
        })

        // Case 3: a date that is clearly in the past
        it('rejects a date 30 days in the past', () => {
            const past = new Date(Date.now() - 30 * 86_400_000).toISOString()
            expect(() => validateDueDateNotPast(past)).toThrow('dueDate-in-past')
        })

        // Case 4: exactly now (same millisecond) — must be rejected (not strictly future)
        it('rejects a timestamp equal to now (not strictly future)', () => {
            const exactlyNow = new Date(Date.now()).toISOString()
            expect(() => validateDueDateNotPast(exactlyNow)).toThrow('dueDate-in-past')
        })

        // Case 5: one millisecond ago — must be rejected
        it('rejects a timestamp 1 ms in the past', () => {
            const oneMillisecondAgo = new Date(Date.now() - 1).toISOString()
            expect(() => validateDueDateNotPast(oneMillisecondAgo)).toThrow('dueDate-in-past')
        })

        // Case 6: one millisecond ahead — must be accepted
        it('accepts a timestamp 1 ms in the future', () => {
            const oneMillisecondAhead = new Date(Date.now() + 1).toISOString()
            expect(() => validateDueDateNotPast(oneMillisecondAhead)).not.toThrow()
        })

        // Case 7: a clearly future date
        it('accepts a date 7 days in the future', () => {
            const future = new Date(Date.now() + 7 * 86_400_000).toISOString()
            expect(() => validateDueDateNotPast(future)).not.toThrow()
        })

        // Case 8: completely non-parseable string → invalid-dueDate (not dueDate-in-past)
        it('throws invalid-dueDate for a non-parseable string', () => {
            expect(() => validateDueDateNotPast('not-a-date')).toThrow('invalid-dueDate')
        })

        // Case 9: empty string → invalid-dueDate
        it('throws invalid-dueDate for an empty string', () => {
            expect(() => validateDueDateNotPast('')).toThrow('invalid-dueDate')
        })
    })

    // ─── buildCreateBillTx rejects past due-dates end-to-end ─────────────────

    describe('buildCreateBillTx — past-date rejection', () => {
        it('rejects a bill with dueDate == "0"', async () => {
            await expect(
                buildCreateBillTx(validPublicKey, 'Rent', 100, '0', false)
            ).rejects.toThrow('dueDate-in-past')
        })

        it('rejects a bill with a past ISO due date', async () => {
            const yesterday = new Date(Date.now() - 86_400_000).toISOString()
            await expect(
                buildCreateBillTx(validPublicKey, 'Rent', 100, yesterday, false)
            ).rejects.toThrow('dueDate-in-past')
        })

        it('rejects a bill with dueDate exactly equal to now', async () => {
            const exactlyNow = new Date(Date.now()).toISOString()
            await expect(
                buildCreateBillTx(validPublicKey, 'Rent', 100, exactlyNow, false)
            ).rejects.toThrow('dueDate-in-past')
        })

        it('accepts a bill with dueDate strictly in the future', async () => {
            const tomorrow = new Date(Date.now() + 86_400_000).toISOString()
            await expect(
                buildCreateBillTx(validPublicKey, 'Rent', 100, tomorrow, false)
            ).resolves.toEqual(expect.any(String))
        })
    })

    // ─── nextDueDateFromNow — recurring bill generation safety ───────────────

    describe('nextDueDateFromNow', () => {
        it('returns a date strictly after now when base is in the past', () => {
            const yesterday = new Date(Date.now() - 86_400_000).toISOString()
            const next = nextDueDateFromNow(yesterday, 30)
            expect(Date.parse(next)).toBeGreaterThan(Date.now())
        })

        it('returns a date strictly after now when base is far in the past (many cycles)', () => {
            // base is 90 days ago, frequency is 7 days → must advance multiple times
            const farPast = new Date(Date.now() - 90 * 86_400_000).toISOString()
            const next = nextDueDateFromNow(farPast, 7)
            expect(Date.parse(next)).toBeGreaterThan(Date.now())
        })

        it('advances exactly one step when base is already in the future', () => {
            const inTwoDays = new Date(Date.now() + 2 * 86_400_000).toISOString()
            const next = nextDueDateFromNow(inTwoDays, 30)
            // The result should be base + 30 days (already > now, one step)
            const expected = Date.parse(inTwoDays) + 30 * 86_400_000
            expect(Date.parse(next)).toBe(expected)
        })

        it('the returned date always passes validateDueDateNotPast', () => {
            const pastBase = new Date(Date.now() - 5 * 86_400_000).toISOString()
            const next = nextDueDateFromNow(pastBase, 7)
            // Must not throw
            expect(() => validateDueDateNotPast(next)).not.toThrow()
        })

        it('throws invalid-dueDate for a non-parseable base date', () => {
            expect(() => nextDueDateFromNow('bad-date', 7)).toThrow('invalid-dueDate')
        })

        it('throws invalid-frequency for frequencyDays <= 0', () => {
            const future = new Date(Date.now() + 86_400_000).toISOString()
            expect(() => nextDueDateFromNow(future, 0)).toThrow('invalid-frequency')
            expect(() => nextDueDateFromNow(future, -1)).toThrow('invalid-frequency')
        })
    })

    describe('buildPayBillTx', () => {
        it('returns a valid XDR for paying a bill', async () => {
            const xdr = await buildPayBillTx(validPublicKey, 'bill-123')
            expect(typeof xdr).toBe('string')
            const { invocation, args } = decodeInvocation(xdr)
            expect(invocation.functionName().toString()).toBe('pay_bill')
            expect(args).toEqual([validPublicKey, 'bill-123'])
        })

        it('throws error for invalid caller', async () => {
            await expect(buildPayBillTx('invalid', 'bill-123')).rejects.toThrow('invalid-caller')
        })

        it('throws error for missing billId', async () => {
            await expect(buildPayBillTx(validPublicKey, '')).rejects.toThrow('invalid-billId')
        })
    })

    describe('buildCancelBillTx', () => {
        it('returns a valid XDR for canceling a bill', async () => {
            const xdr = await buildCancelBillTx(validPublicKey, 'bill-456')
            expect(typeof xdr).toBe('string')
            const { invocation, args } = decodeInvocation(xdr)
            expect(invocation.functionName().toString()).toBe('cancel_bill')
            expect(args).toEqual([validPublicKey, 'bill-456'])
        })

        it('throws error for invalid caller', async () => {
            await expect(buildCancelBillTx('invalid', 'bill-123')).rejects.toThrow('invalid-caller')
        })

        it('throws error for missing billId', async () => {
            await expect(buildCancelBillTx(validPublicKey, '')).rejects.toThrow('invalid-billId')
        })
    })

    describe('getTotalUnpaid', () => {
        const unpaidBill = (owner: string) => ({
            id: 'contract-bill-1',
            owner,
            name: 'Water',
            amount: 50_000_000n,
            due_date: 1785153600n,
            recurring: false,
            status: 'unpaid',
        })

        it('sums the amounts of unpaid bills fetched internally when no list is passed', async () => {
            const bills = [unpaidBill(validPublicKey)]
            sorobanMocks.simulateTransaction.mockResolvedValue({
                result: { retval: StellarSdk.nativeToScVal(bills) },
            })

            const total = await getTotalUnpaid(validPublicKey)

            expect(total).toBe(50)
            expect(sorobanMocks.simulateTransaction).toHaveBeenCalledTimes(1)
        })

        it('reuses an already-fetched bills list instead of re-fetching', async () => {
            const nativeBills = [unpaidBill(validPublicKey)]
            sorobanMocks.simulateTransaction.mockResolvedValue({
                result: { retval: StellarSdk.nativeToScVal(nativeBills) },
            })
            const bills = await getUnpaidBills(validPublicKey)
            const fetchCount = sorobanMocks.simulateTransaction.mock.calls.length

            const total = await getTotalUnpaid(validPublicKey, bills)

            expect(total).toBe(50)
            expect(sorobanMocks.simulateTransaction).toHaveBeenCalledTimes(fetchCount)
        })

        it('returns 0 for an explicitly empty bills list, without fetching', async () => {
            const total = await getTotalUnpaid(validPublicKey, [])
            expect(total).toBe(0)
        })
    })

    describe('bill contract reads', () => {
        const bill = (owner: string) => ({
            id: 'contract-bill-1',
            owner,
            name: 'Water',
            amount: 123_456_789n,
            due_date: 1785153600n,
            recurring: true,
            status: 'unpaid',
        })

        it('decodes amounts, ledger timestamps, and bill fields from a simulation', async () => {
            sorobanMocks.simulateTransaction.mockResolvedValue({
                result: { retval: StellarSdk.nativeToScVal([bill(validPublicKey)]) },
            })

            const bills = await getAllBills(validPublicKey)

            expect(bills).toEqual([{
                id: 'contract-bill-1',
                owner: validPublicKey,
                name: 'Water',
                amount: 12.3456789,
                dueDate: new Date(1785153600 * 1000).toISOString(),
                recurring: true,
                status: 'unpaid',
            }])
            expect(sorobanMocks.simulateTransaction).toHaveBeenCalledOnce()
        })

        it('reads a single bill by ID and owner', async () => {
            sorobanMocks.simulateTransaction.mockResolvedValue({
                result: { retval: StellarSdk.nativeToScVal(bill(validPublicKey)) },
            })

            await expect(getBill('contract-bill-1', validPublicKey)).resolves.toMatchObject({
                id: 'contract-bill-1',
                owner: validPublicKey,
                amount: 12.3456789,
            })
        })

        it('returns an empty list when no bill contract ID is configured', async () => {
            delete process.env.BILL_PAYMENTS_CONTRACT_ID_TESTNET

            await expect(getAllBills(validPublicKey)).resolves.toEqual([])
            expect(sorobanMocks.simulateTransaction).not.toHaveBeenCalled()
        })

        it('propagates simulation failures', async () => {
            sorobanMocks.simulateTransaction.mockRejectedValue(new Error('RPC unavailable'))

            await expect(getAllBills(validPublicKey)).rejects.toThrow('RPC unavailable')
        })

        it('throws not-found when the contract returns no bill', async () => {
            sorobanMocks.simulateTransaction.mockResolvedValue({
                result: { retval: StellarSdk.xdr.ScVal.scvVoid() },
            })

            await expect(getBill('unknown', validPublicKey)).rejects.toThrow('not-found')
        })
    })
})
