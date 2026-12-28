// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Keypair } from "@stellar/stellar-sdk";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import EmergencyTransferPage from "@/app/emergency-transfer/page";
import { CTA_TEST_IDS } from "@/lib/cta-testids";

const { mockApiPost, mockToast } = vi.hoisted(() => ({
  mockApiPost: vi.fn(),
  mockToast: vi.fn(),
}));

vi.mock("@/lib/client/apiClient", () => ({
  apiClient: { post: mockApiPost },
}));

vi.mock("@/lib/context/ToastContext", () => ({
  useToast: () => ({ toast: mockToast }),
}));

vi.mock("@/lib/hooks/useSeo", () => ({
  useSeo: vi.fn(),
}));

vi.mock("@/components/PageHeadingLink", () => ({
  default: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

describe("EmergencyTransferPage", () => {
  const recipientAddress = Keypair.random().publicKey();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  async function advanceToConfirm(user: ReturnType<typeof userEvent.setup>) {
    render(<EmergencyTransferPage />);

    await user.type(screen.getByLabelText("Recipient Name"), "Ada");
    await user.type(screen.getByLabelText("Wallet Address"), recipientAddress);
    await user.click(screen.getByRole("button", { name: "Continue to amount step" }));

    await user.type(screen.getByLabelText("Amount (USDC)"), "25");
    await user.click(screen.getByRole("button", { name: "Continue to review step" }));
    await user.click(
      screen.getByRole("button", {
        name: "Confirm details and proceed to final confirmation",
      }),
    );
    await user.click(screen.getByLabelText(/I confirm this is an urgent transfer/));
    await user.click(
      screen.getByLabelText(/I understand the \$2\.00 priority fee/),
    );
  }

  it("shows the unsigned XDR returned by the build API", async () => {
    const user = userEvent.setup();
    mockApiPost.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ xdr: "UNSIGNED_EMERGENCY_XDR" }),
    });

    await advanceToConfirm(user);
    await user.click(
      screen.getByTestId(CTA_TEST_IDS.flow.emergencyTransferConfirmPrimary),
    );

    expect(
      await screen.findByRole("heading", {
        name: "Unsigned transaction ready to sign",
      }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Unsigned transaction XDR")).toHaveValue(
      "UNSIGNED_EMERGENCY_XDR",
    );
    expect(mockApiPost).toHaveBeenCalledWith(
      "/api/v1/remittance/emergency/build",
      expect.objectContaining({
        idempotencyKey: expect.any(String),
        body: JSON.stringify({
          destinationAccount: recipientAddress,
          amount: "25",
          assetCode: "USDC",
          emergency: true,
        }),
      }),
    );
    expect(mockToast).not.toHaveBeenCalledWith(
      expect.objectContaining({ title: "Emergency transfer submitted" }),
    );
  });

  it("shows a policy violation inline and stays on the confirm step", async () => {
    const user = userEvent.setup();
    mockApiPost.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({ message: "Emergency transfer limit exceeded." }),
    });

    await advanceToConfirm(user);
    await user.click(
      screen.getByTestId(CTA_TEST_IDS.flow.emergencyTransferConfirmPrimary),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Emergency transfer limit exceeded.",
    );
    expect(screen.getByRole("heading", { name: "Final Confirmation" })).toBeInTheDocument();
    expect(
      screen.getByTestId(CTA_TEST_IDS.flow.emergencyTransferConfirmPrimary),
    ).toBeInTheDocument();
  });

  it("shows an error toast when the build request fails", async () => {
    const user = userEvent.setup();
    mockApiPost.mockRejectedValueOnce(new Error("network down"));

    await advanceToConfirm(user);
    await user.click(
      screen.getByTestId(CTA_TEST_IDS.flow.emergencyTransferConfirmPrimary),
    );

    await waitFor(() => {
      expect(mockToast).toHaveBeenCalledWith({
        variant: "error",
        title: "Unable to prepare transfer",
        description: "Please try again.",
      });
    });
    expect(screen.getByRole("heading", { name: "Final Confirmation" })).toBeInTheDocument();
  });

  it("reuses the idempotency key when retrying the same confirmation", async () => {
    const user = userEvent.setup();
    mockApiPost
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({ message: "Try again." }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ xdr: "RETRIED_EMERGENCY_XDR" }),
      });

    await advanceToConfirm(user);
    const confirmButton = screen.getByTestId(
      CTA_TEST_IDS.flow.emergencyTransferConfirmPrimary,
    );
    await user.click(confirmButton);
    await screen.findByRole("alert");
    await user.click(confirmButton);

    await screen.findByRole("heading", {
      name: "Unsigned transaction ready to sign",
    });
    const firstKey = mockApiPost.mock.calls[0][1].idempotencyKey;
    const secondKey = mockApiPost.mock.calls[1][1].idempotencyKey;
    expect(firstKey).toEqual(expect.any(String));
    expect(secondKey).toBe(firstKey);
  });
});
