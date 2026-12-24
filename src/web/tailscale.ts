// 開発機の Tailscale。HTTP サーバーは開発機の `tailscale serve --https=7443` で tailnet の中だけに出す（den からは立てない）。

type Run = (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

/** HTTP サーバーを出す `tailscale serve` の HTTPS のポート。 */
export const SERVE_PORT = 7443;

/** 導入の手順で一度だけ手で打つ `tailscale serve`。`target` は den の HTTP サーバー（例: `http://127.0.0.1:7812`）。 */
export function serveCommand(target: string): string {
  return `tailscale serve --bg --https=${SERVE_PORT} ${target}`;
}

/** 一般のユーザが `tailscale serve` を打てるようにする（一度だけ。operator でないと Access denied になる）。 */
export const OPERATOR_COMMAND = "sudo tailscale set --operator=$USER";

/**
 * 開発機の Tailscale の自分の DNS 名（`tailscale status --json` の `Self.DNSName` の末尾の `.` を除いたもの）。
 * tailscale がない、`BackendState` が `Running` でない（ログインしていない、止めてある、起動中）、読めないときは null。
 */
export async function tailscaleHost(run: Run): Promise<string | null> {
  const result = await run(["tailscale", "status", "--json"]).catch(() => null);
  if (!result || result.code !== 0) return null;
  try {
    const data = JSON.parse(result.stdout) as { BackendState?: unknown; Self?: { DNSName?: unknown } } | null;
    // ログインしてつながっているときだけ（NeedsLogin・Stopped・Starting などは使わない）
    if (data?.BackendState !== "Running") return null;
    const name = typeof data?.Self?.DNSName === "string" ? data.Self.DNSName.trim().replace(/\.$/, "") : "";
    return name || null;
  } catch {
    return null;
  }
}

/** `tailscale serve status --json` の、HTTPS の 7443 番の `/` の向き先。なければ undefined。解釈できなければ投げる。 */
export function serveProxy(statusJson: string): string | undefined {
  const web = (JSON.parse(statusJson || "{}") as { Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }> } | null)?.Web ?? {};
  return Object.entries(web).find(([host]) => host.endsWith(`:${SERVE_PORT}`))?.[1]?.Handlers?.["/"]?.Proxy;
}
