export interface JwtPayload {
  sub: string; // Internal User ID (UUID)
  userId?: string; // Same value as `sub`, for clients
  email?: string; // Absent for wallet-only accounts
  sid?: string; // Session ID for revocation checks
  iat?: number;
  exp?: number;
  iss?: string;
  aud?: string;
}
