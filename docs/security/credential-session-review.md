# Backend Credential & Session Security Review

## Scope

This review covers session-secret management, session-cookie security,
authentication behaviour and Resend API key rotation readiness.

## Session implementation

The API uses a custom HMAC-SHA256 signed session token stored in an HTTP-only
cookie named `olyxee_session`.

The token payload contains:

- `userId`
- `iat` — issued-at timestamp
- `exp` — expiry timestamp

The session duration is 30 days.

The implementation is located in:

```text
artifacts/api-server/src/lib/session.ts
```

## Session cookie security

Current cookie options:

```ts
{
  httpOnly: true,
  sameSite: "lax",
  secure: process.env.NODE_ENV === "production",
  path: "/",
  maxAge: 30 days,
}
```

Assessment:

- httpOnly prevents client side JavaScript from being able to read the session cookie.
- 'Secure' is enabled in production (so the cookie is restricted to HTTPS).
- `sameSite: "lax"` provides a reasonable CSRF baseline while preserving normal
  top-level navigation behavior.
- The 30 day lifetime is very long for a business application. A shorter absolute
  lifetime or periodic re-authentication should be considered in a future
  security improvement.

## Session-secret rotation

The app currently only supports one active SESSION_SECRET.

If the production value is changed:

1. All existing signed session cookies become invalid.
2. All currently authenticated users are logged out.
3. Users will need to sign in again.

This is safe from a security perspective, but it creates an immediate
user-facing disruption.

### Recommended rotation approach

Add support for a previous secret:

```text
SESSION_SECRET=current-secret
SESSION_SECRET_PREVIOUS=previous-secret
```

Rotation procedure:

1. Generate a new cryptographically random SESSION_SECRET.
2. Move the current production secret to SESSION_SECRET_PREVIOUS.
3. Set the new secret as SESSION_SECRET.
4. Deploy or restart the API.
5. Check that existing users are still signed in.
6. Confirm that new logins are getting cookies signed with the new secret.
7. After a safe grace period, remove SESSION_SECRET_PREVIOUS.

During the grace period:

- New cookies are signed with SESSION_SECRET.
- Existing cookies can still be validated using SESSION_SECRET_PREVIOUS
- After the grace period, only the SESSION_SECRET will be accepted.

## Logout and revocation

Logout currently clears the browser cookie:

```ts
res.clearCookie(SESSION_COOKIE, { ...sessionCookieOptions(), maxAge: 0 });
```

However the signed token itself is still valid until its expiry time.

This means that a copied session cookie could still be used after logout until
the 30-day expiry passes.

### Recommended follow-up

Introduce server-side session revocation:

- Store a session ID / token version with the user.
- Check the session version on authenticated requests.
- Increment or invalidate the version on logout, password reset, or account
  deactivation.
- Reject tokens whose version no longer matches the database value.

This should be an independent authentication/security enhancement.

## Resend credential review

`RESEND_API_KEY` is read from the environment in:

```text
artifacts/api-server/src/lib/email.ts
```

The Resend client is created once and cached in memory:

```ts
let resendClient: Resend | null = null;
```

If `RESEND_API_KEY` is changed, the API process must be restarted or redeployed
to make the new key take effect.

If the key is missing, email sending is skipped and the API returns:

```text
Email provider not configured
```

EMAIL_FROM_ADDRESS must be a valid verified sender address. It is also
required for outbound email.

## Resend key rotation plan

1. Create a new Resend API key.
2. Add the new key to the target environment's secret store.
3. Restart or redeploy the API.
4. Send a test transactional email.
5. Confirm successful delivery.
6. Only remove the old Resend API key once the new key has been confirmed to be working.

Keep your API keys separate for dev, sandbox and production where you can.

## Validation plan

After any approved configuration change:

- Run typecheck and the full test suite.
- Confirm that an existing user session is still valid during the course of a secret rotation.
- Confirm a newly signed-in user receives a session cookie signed with the
  current secret.
- Confirm logout will clear the session cookie.
- Confirm the password reset email has been delivered.
- Confirm that the invoice email has been delivered.
- Confirm the tracking update email has been delivered.
- Confirm that deleting the old Resend key doesn't in any way break email delivery.

## Status

- Session secret rotation support: recommended.
- Server side session revocation: recommended follow-up.
- Resend key rotation: operationally safe with a restart/redeploy.
- No immediate secret values should be changed without approval from the
  responsible environment owner.