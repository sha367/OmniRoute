import {
  isMegabrainProvider,
  megabrainWalletError,
} from "@omniroute/open-sse/services/accountFallback/megabrainWallet.ts";

export function buildAllExpiredCredentials(
  connections: Array<{ testStatus: string | null; lastError?: string | null }>,
  provider: string | null = null
) {
  const statusCounts = new Map<string, number>();
  for (const connection of connections) {
    const key = (connection.testStatus || "expired").trim().toLowerCase() || "expired";
    statusCounts.set(key, (statusCounts.get(key) || 0) + 1);
  }
  const expiredStatus =
    [...statusCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "expired";
  // An empty MegaBrain wallet is not fixed by reconnecting: while the connection is parked,
  // clients keep getting the refusal that says where to add credits.
  const emptyWallet =
    isMegabrainProvider(provider) && expiredStatus === "credits_exhausted"
      ? connections.find((connection) => connection.testStatus === "credits_exhausted")
      : undefined;
  return {
    allExpired: true as const,
    expiredCount: connections.length,
    expiredStatus,
    ...(emptyWallet ? { expiredDetail: megabrainWalletError(emptyWallet.lastError) } : {}),
  };
}
