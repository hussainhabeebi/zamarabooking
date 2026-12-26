// ZAMRA B2F wallet (docs/b2f.md → Wallet). Freelancers top up by UPI QR (staff verify the UTR and the
// screenshot), pay approved fare quotes from the balance, and get refunds back to it.
//
// D1 has no interactive transactions, so a balance change is:
//   1. the ledger row is inserted first: its unique indexes (request + type, top-up) stop a second
//      payment, refund or top-up credit for the same thing;
//   2. one conditional UPDATE … RETURNING moves the balance (a debit never overdraws: D1 runs writes
//      one at a time);
//   3. the ledger row gets the balance it produced, or is removed when the debit was refused.
import type { Db } from "@zamrabooking/db";
import { b2fWallets, b2fWalletTxns } from "@zamrabooking/db/schema";
import { and, desc, eq, inArray, sql } from "drizzle-orm";

export const B2F_WALLET_CURRENCY = "INR";
export const TOPUP_MIN = 100;
export const TOPUP_MAX = 500_000;
export const TXN_TYPES = ["TOPUP", "BOOKING", "REFUND", "ADJUSTMENT"] as const;
export type WalletTxnType = (typeof TXN_TYPES)[number];

export const roundMoney = (n: number) => Math.round(n * 100) / 100;

export type WalletResult =
  | { ok: true; balance: number; txnId: string }
  | { ok: false; reason: "INSUFFICIENT"; balance: number }
  | { ok: false; reason: "DUPLICATE" };

async function ensureWallet(db: Db, tenantId: string, freelancerId: string) {
  await db.insert(b2fWallets).values({ freelancerId, tenantId, balance: "0", currency: B2F_WALLET_CURRENCY }).onConflictDoNothing();
}

export async function walletBalance(db: Db, freelancerId: string): Promise<number> {
  const [w] = await db.select({ balance: b2fWallets.balance }).from(b2fWallets).where(eq(b2fWallets.freelancerId, freelancerId)).limit(1);
  return roundMoney(Number(w?.balance ?? 0));
}

const isUnique = (e: unknown) => /UNIQUE constraint failed|SQLITE_CONSTRAINT/i.test(String((e as Error)?.message ?? e));

/** Credits (amount > 0) or debits (amount < 0) the wallet and writes the ledger. Never overdraws. */
export async function applyWalletTxn(db: Db, t: {
  tenantId: string; freelancerId: string; type: WalletTxnType; amount: number;
  requestId?: string | null; topupId?: string | null; note?: string | null; createdBy?: string | null;
}): Promise<WalletResult> {
  const amount = roundMoney(t.amount);
  if (!Number.isFinite(amount) || amount === 0) throw new Error("Wallet amount must be a non-zero number");
  await ensureWallet(db, t.tenantId, t.freelancerId);
  const txnId = crypto.randomUUID();
  try {
    await db.insert(b2fWalletTxns).values({
      id: txnId, tenantId: t.tenantId, freelancerId: t.freelancerId, type: t.type, amount: amount.toFixed(2), balanceAfter: "0",
      requestId: t.requestId ?? null, topupId: t.topupId ?? null, note: t.note ?? null, createdBy: t.createdBy ?? null,
    });
  } catch (e) {
    if (isUnique(e)) return { ok: false, reason: "DUPLICATE" };
    throw e;
  }
  const cond = amount < 0
    ? and(eq(b2fWallets.freelancerId, t.freelancerId), sql`round(${b2fWallets.balance}, 2) >= ${-amount}`)
    : eq(b2fWallets.freelancerId, t.freelancerId);
  const [row] = await db.update(b2fWallets)
    .set({ balance: sql`round(${b2fWallets.balance} + ${amount}, 2)`, updatedAt: new Date() })
    .where(cond)
    .returning({ balance: b2fWallets.balance });
  if (!row) {
    await db.delete(b2fWalletTxns).where(eq(b2fWalletTxns.id, txnId));
    return { ok: false, reason: "INSUFFICIENT", balance: await walletBalance(db, t.freelancerId) };
  }
  const balance = roundMoney(Number(row.balance));
  await db.update(b2fWalletTxns).set({ balanceAfter: balance.toFixed(2) }).where(eq(b2fWalletTxns.id, txnId));
  return { ok: true, balance, txnId };
}

/** What was paid from the wallet for a booking request, and what was refunded. */
export async function requestPayment(db: Db, requestId: string) {
  const rows = await db.select({ type: b2fWalletTxns.type, amount: b2fWalletTxns.amount, createdAt: b2fWalletTxns.createdAt }).from(b2fWalletTxns)
    .where(and(eq(b2fWalletTxns.requestId, requestId), inArray(b2fWalletTxns.type, ["BOOKING", "REFUND"])));
  const paid = rows.find((r) => r.type === "BOOKING");
  const refund = rows.find((r) => r.type === "REFUND");
  return {
    paid: paid ? roundMoney(-Number(paid.amount)) : 0, paidAt: paid?.createdAt ?? null,
    refunded: refund ? roundMoney(Number(refund.amount)) : 0, refundedAt: refund?.createdAt ?? null,
  };
}

export async function walletStatement(db: Db, freelancerId: string, limit = 200) {
  const rows = await db.select().from(b2fWalletTxns).where(eq(b2fWalletTxns.freelancerId, freelancerId)).orderBy(desc(b2fWalletTxns.createdAt)).limit(limit);
  return rows.map((r) => ({ id: r.id, type: r.type, amount: Number(r.amount), balanceAfter: Number(r.balanceAfter), requestId: r.requestId, note: r.note, createdAt: r.createdAt }));
}

export const WALLET_TXN_LABEL: Record<string, string> = {
  TOPUP: "UPI top-up", BOOKING: "Fare paid", REFUND: "Refund", ADJUSTMENT: "Adjustment by ZAMRA",
};
