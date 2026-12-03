import { NextResponse } from "next/server";

import { validateApiKey } from "@/lib/db/apiKeys";
import { extractApiKey, getProviderCredentialsWithQuotaPreflight } from "@/sse/services/auth";

/**
 * KIE task API passthrough for MegaBrain (mb/kie-passthrough).
 *
 *   POST /v1/kie/api/v1/jobs/createTask      → https://api.kie.ai/api/v1/jobs/createTask
 *   GET  /v1/kie/api/v1/jobs/recordInfo?taskId=… → https://api.kie.ai/api/v1/jobs/recordInfo?taskId=…
 *   (and kie's other /api/v1/... task endpoints: Veo, Suno, uploads)
 *
 * The built-in video and image handlers wait for the task inside one request and
 * send kie only a prompt, a duration and an aspect ratio. MegaBrain runs its own
 * job queue (submit now, poll later) and needs every model's own input (image
 * URLs, resolution, sound…), so it calls kie's task API as is, with the key of
 * OmniRoute's active `kie` connection: the key never leaves OmniRoute.
 *
 * Only callers with a valid OmniRoute API key, and only kie's /api/v1/ paths.
 */

export const dynamic = "force-dynamic";

const KIE_BASE = "https://api.kie.ai";
const ALLOWED_PATH = /^api\/v1\/[A-Za-z0-9_\-/.]+$/;
const TIMEOUT_MS = 60_000;

function jsonError(status: number, message: string) {
  return NextResponse.json({ error: { message, type: "kie_passthrough" } }, { status });
}

async function forward(request: Request, path: string[] | undefined) {
  const apiKey = extractApiKey(request);
  if (!apiKey || !(await validateApiKey(apiKey))) {
    return jsonError(401, "A valid OmniRoute API key is required");
  }

  const subPath = (path ?? []).join("/");
  if (!ALLOWED_PATH.test(subPath) || subPath.includes("..")) {
    return jsonError(404, "Unknown KIE path");
  }

  const credentials = (await getProviderCredentialsWithQuotaPreflight("kie")) as {
    apiKey?: string;
    accessToken?: string;
  } | null;
  const token = credentials?.apiKey || credentials?.accessToken;
  if (!token) return jsonError(503, "No active KIE connection");

  const search = new URL(request.url).search;
  let upstream: Response;
  try {
    upstream = await fetch(`${KIE_BASE}/${subPath}${search}`, {
      method: request.method,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: request.method === "POST" ? await request.text() : undefined,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    return jsonError(502, `KIE did not answer: ${error instanceof Error ? error.message : error}`);
  }

  return new Response(await upstream.text(), {
    status: upstream.status,
    headers: { "Content-Type": upstream.headers.get("content-type") || "application/json" },
  });
}

type Context = { params: Promise<{ path?: string[] }> };

export async function GET(request: Request, context: Context) {
  return forward(request, (await context.params).path);
}

export async function POST(request: Request, context: Context) {
  return forward(request, (await context.params).path);
}
