export interface JwtClaims {
  exp?: number;
  iat?: number;
  max_file_count_allowed?: number;
}

export function decodeJwt(token: string): JwtClaims {
  const part = token.split(".")[1];
  if (!part) throw new Error("Invalid upload token");
  const base64 = part.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - (base64.length % 4)) % 4);
  const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes)) as JwtClaims;
}

export function isExpiring(token: string, skewSeconds = 60, nowMs = Date.now()): boolean {
  const { exp } = decodeJwt(token);
  if (typeof exp !== "number") return false;
  return exp * 1000 - nowMs <= skewSeconds * 1000;
}
