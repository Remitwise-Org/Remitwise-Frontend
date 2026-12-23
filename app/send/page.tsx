"use client";

import { useEffect, useRef, useState } from "react";
import { useWallet } from "stellar-wallet-kit";
import { useToast } from "@/lib/context/ToastContext";
import { useClientTranslator } from "@/lib/i18n/client";
import { apiClient } from "@/lib/client/apiClient";
import type { SendTransactionResult } from "@/lib/types/api";
import { useWrongNetwork } from "@/lib/hooks/useWrongNetwork";
import { useTransactionStatus } from "@/lib/hooks/useTransactionStatus";
import EmergencyTransferModal from "./components/EmergencyTransferModal";
import SendHeader from "./components/SendHeader";
import RecipientAddressInput from "./components/RecipientAddressInput";
import AmountCurrencySection from "./components/AmountCurrencySection";
import ReviewStep from "./components/ReviewStep";
import { useClientLocale } from "@/lib/i18n/client";
import { formatCurrency } from "@/lib/utils/format-currency";

type Step = "recipient" | "amount" | "review";

type PreparedPayment = Pick<
  Extract<SendTransactionResult, { success: true }>,
  "xdr" | "networkPassphrase" | "fee"
>;

import { useSeo } from "@/lib/hooks/useSeo";
import Stepper from "@/components/ui/Stepper";

const SEND_STEPS = [
  { id: "recipient", label: "Recipient" },
  { id: "amount", label: "Amount" },
  { id: "review", label: "Review" },
];

export default function SendMoney() {
  useSeo({
    title: "Send Money - RemitWise",
    description: "Fast, secure, and low-cost remittance transfers",
  });

  const [step, setStep] = useState<Step>("recipient");
  const [recipient, setRecipient] = useState("");
  const [amount, setAmount] = useState<number>(0);
  const [currency, setCurrency] = useState<string>("USDC");
  const [showEmergencyModal, setShowEmergencyModal] = useState(false);

  const [isConfirming, setIsConfirming] = useState(false);
  const [isSigningAndSubmitting, setIsSigningAndSubmitting] = useState(false);
  const [sendAnnouncement, setSendAnnouncement] = useState("");
  const [preparedPayment, setPreparedPayment] = useState<PreparedPayment | null>(null);
  const [submittedTx, setSubmittedTx] = useState<{ hash: string; ledger?: number } | null>(null);
  const submitIdempotencyKeyRef = useRef<string | null>(null);

  const { toast } = useToast();
  const { t } = useClientTranslator();
  const locale = useClientLocale();
  const { isConnected, signTransaction } = useWallet();
  const { isWrongNetwork, expectedNetwork } = useWrongNetwork();
  const { status: txStatus, isPolling: isPollingStatus } = useTransactionStatus(
    submittedTx?.hash ?? null,
    { enabled: Boolean(submittedTx?.hash) },
  );

  useEffect(() => {
    if (!submittedTx?.hash) return;
    if (txStatus === "confirmed") {
      setSendAnnouncement("Payment completed on Stellar");
      toast({
        variant: "success",
        title: "Payment completed",
        description: `Transaction ${submittedTx.hash.slice(0, 12)}… confirmed on Stellar.`,
      });
    } else if (txStatus === "failed") {
      setSendAnnouncement("Payment failed on Stellar");
      toast({
        variant: "error",
        title: "Payment failed",
        description: "The transaction failed on the Stellar network.",
      });
    } else if (txStatus === "unknown") {
      setSendAnnouncement("Payment status is still pending");
    }
  }, [txStatus, submittedTx?.hash, toast]);

  const handleRecipientContinue = () => {
    if (recipient) {
      setStep("amount");
    }
  };

  const handleAmountReview = (amt: number, curr: string) => {
    setAmount(amt);
    setCurrency(curr);
    setStep("review");
  };

  /**
   * Submits the remittance to POST /api/send.
   *
   * Request  — {@link SendTransactionRequest}: `{ recipient, amount, currency }`
   * Response — {@link SendTransactionResult}: unsigned transaction XDR on 200,
   *            or `{ success: false, error }` on 4xx/5xx.
   *
   * On success, expose the unsigned payload for the user to sign and submit
   * with a compatible Stellar wallet. Building the transaction does not send it.
   *
   * On failure:
   *  - Session expiry  → `apiClient` redirects automatically; we do nothing.
   *  - Network error   → error toast with `send.error_network` key.
   *  - API 4xx/5xx     → error toast with `send.error_title` + server message.
   *
   * The confirm button stays disabled (`isConfirming`) until the promise settles.
   */
  const handleConfirm = async () => {
    // --- Input guards ---
    if (!recipient || recipient.trim() === "") {
      toast({
        variant: "error",
        title: t("send.error_title"),
        description: t("send.error_missing_recipient"),
      });
      return;
    }

    if (!amount || amount <= 0) {
      toast({
        variant: "error",
        title: t("send.error_title"),
        description: t("send.error_empty_amount"),
      });
      return;
    }

    setSendAnnouncement("Sending…");
    setIsConfirming(true);

    try {
      // --- Call /api/send ---
      const response = await apiClient.post("/api/send", {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipient, amount, currency }),
      });

      // null → session expired; apiClient already triggered redirect
      if (response === null) return;

      const data: SendTransactionResult = await response.json();

      if (!response.ok || !data.success) {
        const errorMsg = !data.success ? data.error : t("send.error_api");
        toast({
          variant: "error",
          title: t("send.error_title"),
          description: errorMsg,
        });
        return;
      }

      submitIdempotencyKeyRef.current = null;
      setSubmittedTx(null);
      setPreparedPayment({
        xdr: data.xdr,
        networkPassphrase: data.networkPassphrase,
        fee: data.fee,
      });
      setSendAnnouncement("Unsigned transaction ready to sign");
      toast({
        variant: "info",
        title: "Transaction ready to sign",
        description: "Sign and send with your connected wallet, or copy the XDR as a fallback.",
      });
    } catch {
      // Network-level failure (fetch rejected)
      toast({
        variant: "error",
        title: t("send.error_title"),
        description: t("send.error_network"),
      });
    } finally {
      setIsConfirming(false);
    }
  };

  const handleSignAndSend = async () => {
    if (!preparedPayment || isSigningAndSubmitting) return;

    if (!isConnected) {
      setSendAnnouncement("Connect a Stellar wallet to sign and send");
      toast({
        variant: "error",
        title: "Wallet not connected",
        description: "Connect your Stellar wallet to sign and send, or use Copy XDR.",
      });
      return;
    }

    if (isWrongNetwork) {
      setSendAnnouncement(`Wrong network. Switch your wallet to ${expectedNetwork}.`);
      toast({
        variant: "error",
        title: "Wrong network",
        description: `Please switch your wallet to ${expectedNetwork} before signing.`,
      });
      return;
    }

    setIsSigningAndSubmitting(true);
    setSendAnnouncement("Waiting for wallet signature…");

    let signedXdr: string;
    try {
      const signedResult = await signTransaction(preparedPayment.xdr, {
        networkPassphrase: preparedPayment.networkPassphrase,
      });
      signedXdr =
        typeof signedResult === "string"
          ? signedResult
          : (signedResult as { signedTxXdr?: string })?.signedTxXdr ?? "";

      if (!signedXdr) {
        throw new Error("Wallet did not return a signed transaction.");
      }
    } catch (error) {
      const message =
        error instanceof Error && error.message
          ? error.message
          : "Transaction signing was rejected in your wallet.";
      setSendAnnouncement("Transaction signature rejected");
      toast({
        variant: "error",
        title: "Signature rejected",
        description: message,
      });
      setIsSigningAndSubmitting(false);
      return;
    }

    setSendAnnouncement("Submitting signed transaction…");

    if (!submitIdempotencyKeyRef.current) {
      submitIdempotencyKeyRef.current =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `send-submit-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }

    try {
      const response = await apiClient.post("/api/v1/transactions/submit", {
        idempotencyKey: submitIdempotencyKeyRef.current,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          signedXdr,
          networkPassphrase: preparedPayment.networkPassphrase,
        }),
      });

      if (response === null) return;

      const data = await response.json();
      if (!response.ok || !data?.hash) {
        const errorMsg = data?.error || "Unable to submit the signed transaction.";
        setSendAnnouncement("Transaction submission failed");
        toast({
          variant: "error",
          title: "Submission failed",
          description: errorMsg,
        });
        return;
      }

      setSubmittedTx({ hash: data.hash, ledger: data.ledger });
      setSendAnnouncement("Transaction submitted. Tracking status…");
      toast({
        variant: "info",
        title: "Transaction submitted",
        description: `Hash: ${data.hash}`,
      });
    } catch {
      setSendAnnouncement("Transaction submission failed");
      toast({
        variant: "error",
        title: "Submission failed",
        description: t("send.error_network"),
      });
    } finally {
      setIsSigningAndSubmitting(false);
    }
  };

  const handleClosePreparedDialog = () => {
    setPreparedPayment(null);
    setSubmittedTx(null);
    submitIdempotencyKeyRef.current = null;
  };

  return (
    <div className="min-h-screen bg-black text-white">
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {sendAnnouncement}
      </div>

      {/* Header */}
      <SendHeader />

      <main className="mx-auto px-4 sm:px-6 max-w-7xl lg:px-8 py-12">
        {/* Step progress indicator */}
        <div className="mx-auto mb-12 max-w-xl">
          <Stepper
            steps={SEND_STEPS}
            currentStep={step}
            onStepClick={(id) => {
              // Only allow navigating back to a previous step
              const target = id as Step;
              const currentIndex = SEND_STEPS.findIndex((s) => s.id === step);
              const targetIndex = SEND_STEPS.findIndex((s) => s.id === target);
              if (targetIndex < currentIndex) {
                setStep(target);
              }
            }}
          />
        </div>

        {/* Step Content */}
        <div className="animate-in fade-in duration-500">
          {step === "recipient" && (
            <div className="max-w-2xl mx-auto">
              <RecipientAddressInput
                initialAddress={recipient}
                onAddressChange={setRecipient}
                onContinue={handleRecipientContinue}
              />
            </div>
          )}

          {step === "amount" && (
            <div className="max-w-2xl mx-auto">
              <AmountCurrencySection
                onReview={handleAmountReview}
                onBack={() => setStep("recipient")}
              />
            </div>
          )}

          {step === "review" && (
            <ReviewStep
              recipient={recipient}
              amount={amount}
              currency={currency}
              onConfirm={handleConfirm}
              onBack={() => setStep("amount")}
              onEmergencyAction={() => setShowEmergencyModal(true)}
              isPending={isConfirming}
            />
          )}
        </div>
      </main>

      {/* Modals */}
      <EmergencyTransferModal
        isOpen={showEmergencyModal}
        onClose={() => setShowEmergencyModal(false)}
      />

      {preparedPayment && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="prepared-payment-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
        >
          <section className="w-full max-w-2xl rounded-2xl border border-white/10 bg-[#0A0A0A] p-6 text-white">
            {submittedTx ? (
              <>
                <h2 id="prepared-payment-title" className="text-xl font-semibold">
                  Transaction submitted
                </h2>
                <p className="mt-2 text-sm text-gray-400">
                  Your signed payment has been submitted to Stellar Horizon.
                </p>
                <div className="mt-4 space-y-2 rounded-lg border border-white/10 bg-black p-4 text-sm">
                  <p className="break-all font-mono text-xs text-gray-300">
                    Hash: <span data-testid="submitted-tx-hash">{submittedTx.hash}</span>
                  </p>
                  {submittedTx.ledger !== undefined && (
                    <p className="text-xs text-gray-400">Ledger: {submittedTx.ledger}</p>
                  )}
                  <p className="text-sm font-medium" data-testid="submitted-tx-status">
                    Status:{" "}
                    {txStatus === "confirmed"
                      ? "Completed"
                      : txStatus === "failed"
                        ? "Failed"
                        : txStatus === "unknown"
                          ? "Pending confirmation"
                          : isPollingStatus || txStatus === "pending"
                            ? "Pending confirmation…"
                            : "Submitted"}
                  </p>
                </div>
                <div className="mt-4 flex justify-end gap-3">
                  <button
                    type="button"
                    onClick={handleClosePreparedDialog}
                    className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white"
                  >
                    Close
                  </button>
                </div>
              </>
            ) : (
              <>
                <h2 id="prepared-payment-title" className="text-xl font-semibold">
                  Unsigned transaction ready to sign
                </h2>
                <p className="mt-2 text-sm text-gray-400">
                  Review and sign with your connected Stellar wallet to submit, or copy the XDR as a fallback.
                </p>
                {isWrongNetwork && (
                  <p role="alert" className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
                    Your wallet is on the wrong network. Switch to {expectedNetwork} before signing.
                  </p>
                )}
                <p className="mt-3 text-sm text-gray-300">
                  Network fee:{" "}
                  {formatCurrency(
                    Number(preparedPayment.fee) / 10_000_000,
                    "XLM",
                    locale,
                    { minimumFractionDigits: 0, maximumFractionDigits: 7 },
                  )}
                </p>
                <p className="mt-1 break-all text-xs text-gray-500">
                  Network: {preparedPayment.networkPassphrase}
                </p>
                <textarea
                  aria-label="Unsigned transaction XDR"
                  readOnly
                  value={preparedPayment.xdr}
                  className="mt-4 h-32 w-full resize-y rounded-lg border border-white/10 bg-black p-3 font-mono text-xs text-gray-300"
                />
                <div className="mt-4 flex flex-wrap justify-end gap-3">
                  <button
                    type="button"
                    onClick={handleClosePreparedDialog}
                    disabled={isSigningAndSubmitting}
                    className="rounded-lg border border-white/10 px-4 py-2 text-sm text-gray-300 disabled:opacity-50"
                  >
                    Close
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(preparedPayment.xdr);
                        toast({ variant: "success", title: "Transaction XDR copied" });
                      } catch {
                        toast({
                          variant: "error",
                          title: t("send.error_title"),
                          description: "Unable to copy the transaction XDR.",
                        });
                      }
                    }}
                    className="rounded-lg border border-white/20 px-4 py-2 text-sm font-semibold text-white"
                  >
                    Copy XDR
                  </button>
                  <button
                    type="button"
                    onClick={handleSignAndSend}
                    disabled={isSigningAndSubmitting}
                    className="rounded-lg bg-red-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
                  >
                    {isSigningAndSubmitting ? "Signing & sending…" : "Sign & send"}
                  </button>
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
