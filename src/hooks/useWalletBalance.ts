import { useEffect, useState } from "react";
import { getWallet } from "@/lib/db";

const POLL_MS = 15_000;

/** Polls a user's wallet balance (admins may read any uid). `null` while loading. */
export function useWalletBalance(userId: string | null | undefined): number | null {
  const [balance, setBalance] = useState<number | null>(null);

  useEffect(() => {
    if (!userId) return;
    let alive = true;
    setBalance(null);
    const load = async () => {
      try {
        const w = await getWallet(undefined, userId);
        if (alive) setBalance(Number(w?.balance ?? 0));
      } catch {
        if (alive) setBalance((b) => b ?? 0);
      }
    };
    load();
    const timer = setInterval(load, POLL_MS);
    return () => { alive = false; clearInterval(timer); };
  }, [userId]);

  return balance;
}
