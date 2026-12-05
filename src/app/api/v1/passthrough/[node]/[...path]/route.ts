import { NextResponse } from "next/server";

import { validateApiKey } from "@/lib/db/apiKeys";
import { getProviderNodeById } from "@/lib/db/providers/nodes";
import { extractApiKey, getProviderCredentialsWithQuotaPreflight } from "@/sse/services/auth";

/**
 * Passthrough to a provider node's own API for MegaBrain (mb/node-passthrough).
 *
 *   POST /v1/passthrough/<node id>/api/generate/submit → <node origin>/api/generate/submit
 *   GET  /v1/passthrough/<node id>/v1/tasks/<task id>  → <node origin>/v1/tasks/<task id>
 *
 * Resellers such as PoYo and APIMart sell media models through task APIs of
 * their own (submit now, poll later) that no OmniRoute handler speaks. MegaBrain
 * runs its own media queue and calls those APIs as they are, with the key of the
 * node's active connection, so the key never leaves OmniRoute: the same idea as
 * the kie passthrough (/v1/kie/*), for any node, without a rebuild per reseller.
 *
 * The node's origin is its base URL without the path (https://api.poyo.ai/v1 →
 * https://api.poyo.ai); the caller gives the whole path below it. Only callers
 * with a valid OmniRoute API key, only GET and POST, only plain paths.
 */

export const dynamic = "force-dynamic";

const ALLOWED_PATH = /^[A-Za-z0-9_\-/.]+$/;
const TIMEOUT_MS = 60_000;

/**
 * Providers whose media API lives on another host than the LLM API their node
 * points at, with the same key. A path below `api/` goes there instead:
 * Kinovi's LLM API is llm.kinovi.ai, its media task API kinovi.ai/api/v1
 * (kinovi.ai/docs/api.md, read 2026-12-05; one key for both).
 */
const MEDIA_ORIGINS: Readonly<Record<string, string>> = {
  "https://llm.kinovi.ai": "https://kinovi.ai",
};

function jsonError(status: number, message: string) {
  return NextResponse.json({ error: { message, type: "node_passthrough" } }, { status });
}

type Credentials = {
  apiKey?: string;
  accessToken?: string;
  providerSpecificData?: { baseUrl?: unknown };
} | null;

async function forward(request: Request, nodeId: string, path: string[] | undefined) {
  const apiKey = extractApiKey(request);
  if (!apiKey || !(await validateApiKey(apiKey))) {
    return jsonError(401, "A valid OmniRoute API key is required");
  }

  const subPath = (path ?? []).join("/");
  if (!subPath || !ALLOWED_PATH.test(subPath) || subPath.includes("..")) {
    return jsonError(404, "Unknown path");
  }

  const node = (await getProviderNodeById(nodeId)) as { baseUrl?: unknown } | null;
  if (!node) return jsonError(404, "Unknown provider node");

  const credentials = (await getProviderCredentialsWithQuotaPreflight(nodeId)) as Credentials;
  const token = credentials?.apiKey || credentials?.accessToken;
  if (!token) return jsonError(503, "No active connection for this node");

  const base = credentials?.providerSpecificData?.baseUrl || node.baseUrl;
  let origin: string;
  try {
    origin = new URL(String(base)).origin;
  } catch {
    return jsonError(503, "The node has no valid base URL");
  }
  if (subPath.startsWith("api/") && MEDIA_ORIGINS[origin]) origin = MEDIA_ORIGINS[origin];

  const search = new URL(request.url).search;
  let upstream: Response;
  try {
    upstream = await fetch(`${origin}/${subPath}${search}`, {
      method: request.method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: request.method === "POST" ? await request.text() : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    return jsonError(
      502,
      `The provider did not answer: ${error instanceof Error ? error.message : error}`
    );
  }

  return new Response(await upstream.text(), {
    status: upstream.status,
    headers: { "Content-Type": upstream.headers.get("content-type") || "application/json" },
  });
}

type Context = { params: Promise<{ node: string; path?: string[] }> };

export async function GET(request: Request, context: Context) {
  const { node, path } = await context.params;
  return forward(request, node, path);
}

export async function POST(request: Request, context: Context) {
  const { node, path } = await context.params;
  return forward(request, node, path);
}
