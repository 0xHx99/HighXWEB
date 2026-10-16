// "The wallet balance changed" signal (after a purchase, top-up, spin…), so
// balance displays re-read now instead of on their next poll.

const WALLET_EVENT = "hx:wallet-changed";

export function notifyWalletChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(WALLET_EVENT));
}

/** Returns an unsubscribe function. */
export function onWalletChanged(listener: () => void): () => void {
  window.addEventListener(WALLET_EVENT, listener);
  return () => window.removeEventListener(WALLET_EVENT, listener);
}
