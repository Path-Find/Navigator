-- Who has connected Claude to the online MCP server (api/oauth.ts and api/mcp.ts).
-- Codes and tokens are only kept as SHA-256 hashes. Run this before deploying the code that
-- uses it: account export and deletion read mcp_grants.
--
-- To disconnect everything at once:
--   UPDATE public.mcp_grants SET revoked_at = now() WHERE revoked_at IS NULL;

-- One approval on the consent page. It starts with a single-use code, which is swapped for tokens.
CREATE TABLE IF NOT EXISTS public.mcp_grants (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    client_id text NOT NULL,
    resource text NOT NULL,
    redirect_uri text NOT NULL,
    code_hash text NOT NULL UNIQUE,
    code_challenge text NOT NULL,
    code_expires_at timestamptz NOT NULL,
    code_used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_mcp_grants_user_id ON public.mcp_grants (user_id);

CREATE TABLE IF NOT EXISTS public.mcp_tokens (
    token_hash text PRIMARY KEY,
    grant_id uuid NOT NULL REFERENCES public.mcp_grants(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('access', 'refresh')),
    expires_at timestamptz NOT NULL,
    -- Set when a refresh token is swapped for a new one. Seeing it again means it was copied.
    used_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_grant_id ON public.mcp_tokens (grant_id);
CREATE INDEX IF NOT EXISTS idx_mcp_tokens_expires_at ON public.mcp_tokens (expires_at);

-- New tables are granted to "authenticated" by default. Only the database owner may use these.
ALTER TABLE public.mcp_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcp_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mcp_grants FROM PUBLIC, authenticated, anonymous;
REVOKE ALL ON public.mcp_tokens FROM PUBLIC, authenticated, anonymous;
