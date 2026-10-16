import { useState, useEffect, useRef } from "react";
import { getWallet } from "@/lib/db";
import { useAuth } from "@/contexts/AuthContext";
import { getAccessToken } from "@/lib/api";
import { onWalletChanged } from "@/lib/walletEvents";

export const useWallet = () => {
  const { user } = useAuth();
  const [balance, setBalance] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (!user) {
      setBalance(0);
      setLoading(false);
      return;
    }

    const fetchBalance = async () => {
      const token = getAccessToken();
      if (!token) return;
      try {
        const wallet = await getWallet(token);
        setBalance(wallet?.balance ?? 0);
      } catch {
        // keep stale value
      } finally {
        setLoading(false);
      }
    };

    fetchBalance();
    intervalRef.current = setInterval(fetchBalance, 30_000);
    const off = onWalletChanged(fetchBalance); // purchases re-read at once
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
      off();
    };
  }, [user]);

  return { balance, loading };
};
