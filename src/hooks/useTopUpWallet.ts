import { useState, useCallback, useEffect } from "react";
import { getWallet, getWalletLedger } from "@/lib/db";
import { getAccessToken } from "@/lib/api";

export interface TopUpRecord {
  id: string;
  amount: number;
  transRef: string;
  status: "success" | "failed" | "duplicate";
  createdAt: any;
  slipData?: any;
}

export const useTopUpWallet = (userId?: string) => {
  const [balance, setBalance] = useState(0);
  const [loadingBalance, setLoadingBalance] = useState(true);
  const [topUpHistory, setTopUpHistory] = useState<TopUpRecord[]>([]);
  const [showHistory, setShowHistory] = useState(false);

  const loadBalance = useCallback(async () => {
    if (!userId) return;
    const token = getAccessToken();
    if (!token) return;
    try {
      const wallet = await getWallet(token, userId);
      setBalance(wallet?.balance ?? 0);
    } catch {
      // keep stale value
    } finally {
      setLoadingBalance(false);
    }
  }, [userId]);

  const loadHistory = useCallback(async () => {
    if (!userId) return;
    const token = getAccessToken();
    if (!token) return;
    try {
      const { entries } = await getWalletLedger(token, { uid: userId, limit: 50 });
      const records: TopUpRecord[] = entries
        .filter((e) => String(e.type || "").startsWith("topup"))
        .map((e) => ({
          id: String(e.id || ""),
          amount: Number(e.amount || 0),
          transRef: String(e.ref_id || ""),
          status: (e.meta as any)?.status || "success",
          createdAt: e.created_at,
          slipData: (e.meta as any)?.slipData,
        }));
      setTopUpHistory(records);
    } catch {
      // keep stale value
    }
  }, [userId]);

  useEffect(() => {
    loadBalance();
    loadHistory();
  }, [loadBalance, loadHistory]);

  const toggleHistory = () => {
    setShowHistory((prev) => {
      if (!prev) loadHistory();
      return !prev;
    });
  };

  return {
    balance,
    setBalance,
    loadingBalance,
    topUpHistory,
    showHistory,
    toggleHistory,
    loadBalance,
    loadHistory,
  };
};
