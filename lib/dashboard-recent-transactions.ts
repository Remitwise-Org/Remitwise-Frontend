import { formatCurrency } from '@/lib/utils/format-currency';
import { parseISO, format } from 'date-fns';

export interface MappedRecentTransaction {
    id: string;
    date: string;
    description: string;
    amount: string;
    status: 'Completed' | 'Pending' | 'Failed';
    category: string;
}

/**
 * Maps RemittanceSummary['recentTransactions'] (from the dashboard API)
 * to the widget's Transaction row format.
 *
 * RemittanceSummary recentTransactions shape:
 *   id: string;
 *   amount: number;
 *   currency: string;
 *   recipient: string;
 *   status: "pending" | "completed" | "failed";
 *   createdAt: string; // ISO-8601
 *
 * Widget row shape:
 *   id: string;
 *   date: string;        // via date-fns, MMM d, yyyy
 *   description: string; // "Remittance to G...ABCD" with shortened address
 *   amount: string;      // formatted currency via formatCurrency
 *   status: 'Completed' | 'Pending' | 'Failed';
 *   category: string;    // currency code
 */
export function mapRemittanceTransactions(
    txs: Array<{
        id: string;
        amount: number;
        currency: string;
        recipient: string;
        status: 'pending' | 'completed' | 'failed';
        createdAt: string;
    }>,
): MappedRecentTransaction[] {
    return txs.map((tx) => {
        const capitalizedStatus =
            tx.status === 'completed'
                ? 'Completed'
                : tx.status === 'pending'
                    ? 'Pending'
                    : 'Failed';

        // Shortened recipient address: first 4 + last 4 chars, masked with ...
        const recipientDisplay =
            tx.recipient.length > 8
                ? tx.recipient.substring(0, 4) + '...' + tx.recipient.substring(tx.recipient.length - 4)
                : tx.recipient;

        // Description: "Remittance to G..." with shortened address
        const description = `Remittance to ${recipientDisplay}`;

        // Format date: MMM d, yyyy
        const date = format(parseISO(tx.createdAt), 'MMM d, yyyy');

        // Format amount with currency
        const amount = formatCurrency(tx.amount, tx.currency, 'en-US');

        return {
            id: tx.id,
            date,
            description,
            amount,
            status: capitalizedStatus,
            category: tx.currency,
        };
    });
}
