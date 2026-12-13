import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const corsHeaders = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "authorization, x-client-info, apikey, content-type",
  "access-control-allow-methods": "POST, OPTIONS",
  "cache-control": "no-store",
  "content-type": "application/json",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: corsHeaders });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const authorization = req.headers.get("authorization") ?? "";
  const match = authorization.match(/^Bearer\s+(.+)$/i);
  if (!match) return json({ error: "unauthorized" }, 401);
  const accessToken = match[1];

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? Deno.env.get("SUPABASE_SECRET_KEY") ?? "";
  if (!supabaseUrl || !anonKey || !serviceKey) return json({ error: "server_not_configured" }, 503);

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: userResult, error: userError } = await userClient.auth.getUser(accessToken);
  const user = userResult?.user;
  if (userError || !user || !user.id) return json({ error: "unauthorized" }, 401);

  const { data: isOwner, error: ownerError } = await userClient.rpc("is_recursive_earth_owner");
  if (ownerError || isOwner !== true) return json({ error: "owner_authorization_required" }, 403);

  let body: Record<string, unknown>;
  try {
    const raw = await req.text();
    if (raw.length > 10_000_000) return json({ error: "request_too_large" }, 413);
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json({ error: "invalid_request" }, 400);
    body = parsed as Record<string, unknown>;
  } catch {
    return json({ error: "invalid_json" }, 400);
  }

  const serviceClient = createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  if (body.action === "read") {
    const { data, error } = await serviceClient.rpc("read_recursive_earth_recoin_snapshot");
    if (error) return json({ error: "snapshot_read_failed" }, 502);
    return json({ data });
  }

  if (body.action === "commit") {
    if (!Number.isSafeInteger(body.expectedRevision) || (body.expectedRevision as number) < 0 ||
        typeof body.mutationId !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.mutationId) ||
        !body.snapshot || typeof body.snapshot !== "object" || Array.isArray(body.snapshot)) {
      return json({ error: "invalid_commit_request" }, 400);
    }
    // Resolve the verified Auth UUID to the canonical Recursive Earth identity.
    // The live identities table deliberately has no direct service-role SELECT grant;
    // this narrowly scoped RPC returns only the active internal identity UUID.
    const { data: actorIdentityId, error: identityError } = await serviceClient.rpc(
      "resolve_recursive_earth_sync_identity",
      { p_external_auth_id: user.id },
    );
    if (
      identityError ||
      typeof actorIdentityId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(actorIdentityId)
    ) {
      return json({ error: "canonical_identity_mapping_unavailable" }, 503);
    }

    const action = body.expectedRevision === 0 ? "owner_bootstrap" : "sync_commit";
    const { data, error } = await serviceClient.rpc("commit_recursive_earth_recoin_snapshot", {
      p_expected_revision: body.expectedRevision,
      p_mutation_id: body.mutationId,
      p_snapshot: body.snapshot,
      p_actor_local_id: actorIdentityId,
      p_actor_email: user.email ?? `user:${user.id}`,
      p_action: action,
    });
    if (error) return json({ error: "snapshot_commit_failed" }, 502);
    return json({ data });
  }

  return json({ error: "unsupported_action" }, 400);
});
