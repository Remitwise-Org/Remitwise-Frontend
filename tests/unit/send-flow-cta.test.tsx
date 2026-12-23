// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Keypair } from '@stellar/stellar-sdk'

import SendMoney from '@/app/send/page'
import AmountCurrencySection from '@/app/send/components/AmountCurrencySection'
import RecipientAddressInput from '@/app/send/components/RecipientAddressInput'
import ReviewStep from '@/app/send/components/ReviewStep'
import { CTA_TEST_IDS } from '@/lib/cta-testids'

const mockToast = vi.fn()
const mockSignTransaction = vi.fn()
const mockUseWallet = vi.fn()
const mockUseWrongNetwork = vi.fn()
const mockApiPost = vi.fn()
const mockApiGet = vi.fn()

vi.mock('stellar-wallet-kit', () => ({
  useWallet: () => mockUseWallet(),
}))

vi.mock('@/lib/hooks/useWrongNetwork', () => ({
  useWrongNetwork: () => mockUseWrongNetwork(),
}))

vi.mock('@/lib/context/ToastContext', () => ({
  useToast: () => ({ toast: mockToast }),
}))

vi.mock('@/lib/client/apiClient', () => ({
  apiClient: {
    post: (...args: unknown[]) => mockApiPost(...args),
    get: (...args: unknown[]) => mockApiGet(...args),
  },
}))

vi.mock('@/lib/hooks/useSeo', () => ({
  useSeo: vi.fn(),
}))

vi.mock('@/app/send/components/SendHeader', () => ({
  default: () => <header data-testid="send-header">Send Header</header>,
}))

vi.mock('@/app/send/components/EmergencyTransferModal', () => ({
  default: () => null,
}))

vi.mock('@/components/ui/Stepper', () => ({
  default: () => <div data-testid="stepper" />,
}))

vi.mock('@/lib/context/RatesContext', () => ({
  useExchangeRates: () => ({
    rates: [],
    loading: false,
    stale: false,
    error: null,
    refresh: vi.fn(),
  }),
}))

vi.mock('@/lib/i18n/client', () => ({
  useClientTranslator: () => ({
    t: (key: string) => key,
  }),
  useClientLocale: () => 'en-US',
}))

describe('send flow primary CTAs', () => {
  it('renders stable test ids for each primary send step CTA', () => {
    const { unmount } = render(
      <RecipientAddressInput initialAddress="GAFAMILYXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX" />
    )
    expect(screen.getByTestId(CTA_TEST_IDS.flow.sendRecipientPrimary)).toBeInTheDocument()

    unmount()
    render(<AmountCurrencySection />)
    expect(screen.getByTestId(CTA_TEST_IDS.flow.sendAmountPrimary)).toBeInTheDocument()

    render(
      <ReviewStep
        recipient="GAFAMILYXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX"
        amount={100}
        currency="USDC"
        onConfirm={vi.fn()}
        onBack={vi.fn()}
        onEmergencyAction={vi.fn()}
      />
    )
    expect(screen.getByTestId(CTA_TEST_IDS.flow.sendReviewPrimary)).toBeInTheDocument()
  })

  describe('disabled tooltips', () => {
    it('shows tooltip on disabled RecipientAddressInput CTA when hovered', async () => {
      const user = userEvent.setup()
      render(<RecipientAddressInput />)

      const button = screen.getByTestId(CTA_TEST_IDS.flow.sendRecipientPrimary)
      expect(button).toBeDisabled()

      await user.hover(button)
      expect(screen.getByTestId('disabled-tooltip')).toHaveTextContent(
        'Enter a valid Stellar address to continue'
      )
    })

    it('shows tooltip on disabled AmountCurrencySection CTA when hovered', async () => {
      const user = userEvent.setup()
      render(<AmountCurrencySection />)

      const button = screen.getByTestId(CTA_TEST_IDS.flow.sendAmountPrimary)
      expect(button).toBeDisabled()

      await user.hover(button)
      expect(screen.getByTestId('disabled-tooltip')).toHaveTextContent(
        'Enter an amount between $1 and $10,000 to continue'
      )
    })

    it('shows tooltip on disabled ReviewStep CTA when pending and hovered', async () => {
      const user = userEvent.setup()
      render(
        <ReviewStep
          recipient="GAFAMILYXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX"
          amount={100}
          currency="USDC"
          onConfirm={vi.fn()}
          onBack={vi.fn()}
          onEmergencyAction={vi.fn()}
          isPending={true}
        />
      )

      const button = screen.getByTestId(CTA_TEST_IDS.flow.sendReviewPrimary)
      expect(button).toBeDisabled()

      await user.hover(button)
      expect(screen.getByTestId('disabled-tooltip')).toHaveTextContent(
        'Your transaction is being processed, please wait'
      )
    })

    it('does not show tooltip on ReviewStep CTA when not pending', () => {
      render(
        <ReviewStep
          recipient="GAFAMILYXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX"
          amount={100}
          currency="USDC"
          onConfirm={vi.fn()}
          onBack={vi.fn()}
          onEmergencyAction={vi.fn()}
          isPending={false}
        />
      )

      const button = screen.getByTestId(CTA_TEST_IDS.flow.sendReviewPrimary)
      expect(button).toBeEnabled()
      expect(screen.queryByTestId('disabled-tooltip')).not.toBeInTheDocument()
    })
  })
})

describe('SendMoney sign, submit, and status tracking', () => {
  const VALID_RECIPIENT = Keypair.random().publicKey()

  async function advanceToPreparedDialog(user: ReturnType<typeof userEvent.setup>) {
    mockApiPost.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          xdr: 'UNSIGNED_XDR_PAYLOAD',
          networkPassphrase: 'Test SDF Network ; September 2015',
          fee: '100',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    )

    render(<SendMoney />)

    const addressInput = screen.getByRole('textbox')
    await user.type(addressInput, VALID_RECIPIENT)
    await user.click(screen.getByTestId(CTA_TEST_IDS.flow.sendRecipientPrimary))

    const amountInput = await screen.findByPlaceholderText('0.00')
    await user.type(amountInput, '25')
    await user.click(screen.getByTestId(CTA_TEST_IDS.flow.sendAmountPrimary))

    await user.click(screen.getByTestId(CTA_TEST_IDS.flow.sendReviewPrimary))

    await screen.findByRole('heading', { name: 'Unsigned transaction ready to sign' })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockUseWallet.mockReturnValue({
      isConnected: true,
      signTransaction: mockSignTransaction,
    })
    mockUseWrongNetwork.mockReturnValue({
      isWrongNetwork: false,
      expectedNetwork: 'testnet',
      activeNetwork: 'testnet',
    })
  })

  it('signs with the connected wallet, submits with an idempotency key, and tracks final status', async () => {
    const user = userEvent.setup()
    await advanceToPreparedDialog(user)

    expect(screen.getByRole('button', { name: 'Copy XDR' })).toBeInTheDocument()

    mockSignTransaction.mockResolvedValueOnce({ signedTxXdr: 'SIGNED_XDR_PAYLOAD' })
    mockApiPost.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ hash: 'f'.repeat(64), ledger: 987654 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    )
    mockApiGet.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ hash: 'f'.repeat(64), status: 'completed' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    )

    await user.click(screen.getByRole('button', { name: 'Sign & send' }))

    expect(mockSignTransaction).toHaveBeenCalledWith('UNSIGNED_XDR_PAYLOAD', {
      networkPassphrase: 'Test SDF Network ; September 2015',
    })

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledWith(
        '/api/v1/transactions/submit',
        expect.objectContaining({
          idempotencyKey: expect.any(String),
          body: JSON.stringify({
            signedXdr: 'SIGNED_XDR_PAYLOAD',
            networkPassphrase: 'Test SDF Network ; September 2015',
          }),
        })
      )
    })

    expect(await screen.findByTestId('submitted-tx-hash')).toHaveTextContent('f'.repeat(64))
    await waitFor(() => {
      expect(screen.getByTestId('submitted-tx-status')).toHaveTextContent('Status: Completed')
    })
  })

  it('shows an error toast when wallet signing is rejected', async () => {
    const user = userEvent.setup()
    await advanceToPreparedDialog(user)

    mockSignTransaction.mockRejectedValueOnce(new Error('User declined access'))

    await user.click(screen.getByRole('button', { name: 'Sign & send' }))

    await waitFor(() => {
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({
          variant: 'error',
          title: 'Signature rejected',
          description: 'User declined access',
        })
      )
    })
    expect(mockApiPost).toHaveBeenCalledTimes(1)
  })

  it('blocks signing and shows an error toast when on the wrong network', async () => {
    const user = userEvent.setup()
    mockUseWrongNetwork.mockReturnValue({
      isWrongNetwork: true,
      expectedNetwork: 'testnet',
      activeNetwork: 'mainnet',
    })
    await advanceToPreparedDialog(user)

    await user.click(screen.getByRole('button', { name: 'Sign & send' }))

    expect(mockSignTransaction).not.toHaveBeenCalled()
    expect(mockToast).toHaveBeenCalledWith(
      expect.objectContaining({
        variant: 'error',
        title: 'Wrong network',
      })
    )
  })

  it('shows an error toast when transaction submission fails', async () => {
    const user = userEvent.setup()
    await advanceToPreparedDialog(user)

    mockSignTransaction.mockResolvedValueOnce('SIGNED_XDR_PAYLOAD')
    mockApiPost.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: 'Transaction rejected by Stellar network (tx_bad_seq).' }),
        { status: 409, headers: { 'Content-Type': 'application/json' } }
      )
    )

    await user.click(screen.getByRole('button', { name: 'Sign & send' }))

    await waitFor(() => {
      expect(mockToast).toHaveBeenCalledWith(
        expect.objectContaining({
          variant: 'error',
          title: 'Submission failed',
          description: 'Transaction rejected by Stellar network (tx_bad_seq).',
        })
      )
    })
  })
})