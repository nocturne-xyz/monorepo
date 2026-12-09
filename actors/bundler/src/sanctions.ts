import { Address } from "@nocturne-xyz/core";
import * as ethers from "ethers";
import SanctionsListAbi from "./abis/SanctionsList.json";

// Legacy Chainalysis sanctions oracle on Ethereum mainnet (stopped updating March 2026).
const CHAIN_ID_TO_SANCTIONS_LIST_CONTRACT: Record<number, Address> = {
  1: "0x40c57923924b5c5c5455c48d93317139addac8fb",
};

interface SanctionsApiResult {
  sanctions?: {
    complete?: boolean;
    status?: string | null;
  };
}

function validateHttpsSanctionsBaseUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("SANCTIONS_API_URL must be a valid https:// URL");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("SANCTIONS_API_URL must use https://");
  }
  if (parsed.username || parsed.password) {
    throw new Error("SANCTIONS_API_URL must not include credentials");
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/, "");
}

async function isSanctionedViaApi(
  address: Address,
  apiBaseUrl: string
): Promise<boolean> {
  const base = validateHttpsSanctionsBaseUrl(apiBaseUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const headers: Record<string, string> = { Accept: "application/json" };
    const apiKey = process.env.SANCTIONS_API_KEY?.trim();
    if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }
    const res = await fetch(
      `${base}/v1/check/${encodeURIComponent(address)}?only=sanctions`,
      { headers, signal: controller.signal }
    );
    if (!res.ok) {
      throw new Error(`Sanctions API returned HTTP ${res.status}`);
    }
    const body = (await res.json()) as SanctionsApiResult;
    if (body.sanctions?.complete !== true) {
      throw new Error("Sanctions API response was incomplete");
    }
    const status = body.sanctions?.status;
    if (status === "SANCTIONED") return true;
    if (status === "NONE" || status === "UNSANCTIONED") return false;
    throw new Error("Sanctions API returned an unrecognized status");
  } finally {
    clearTimeout(timer);
  }
}

export async function isSanctionedAddress(
  provider: ethers.providers.Provider,
  address: Address
): Promise<boolean> {
  const apiBaseUrl = process.env.SANCTIONS_API_URL?.trim();
  if (apiBaseUrl) {
    return isSanctionedViaApi(address, apiBaseUrl);
  }

  const chainId = (await provider.getNetwork()).chainId;
  const oracleAddress =
    process.env.SANCTIONS_ORACLE_ADDRESS?.trim() ||
    CHAIN_ID_TO_SANCTIONS_LIST_CONTRACT[chainId];
  // skip check if there's no sanctions contract on this chain
  if (!oracleAddress) {
    return false;
  }

  const contract = new ethers.Contract(
    oracleAddress,
    SanctionsListAbi,
    provider
  );
  return (await contract.isSanctioned(address)) as unknown as boolean;
}
