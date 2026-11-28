# Security and Engineering Notes

This file records the important engineering problems, the decisions discussed for this authentication module, and the production-hardening work that should be verified before release.

> **Accuracy boundary:** The Redis user-scoped key, Lua-script coordination, PostgreSQL account fields, SMTP email flow, and `/resend-verification` route suffix are supported by the project discussion. Items in the checklist are security requirements or recommendations unless the source code and tests prove they are already implemented.

## 1. Engineering challenges and how the design addresses them

### Challenge A — Two server instances can process the same resend request

**Scenario:** Instance A and instance B both receive a resend request for the same user within a few milliseconds. A local variable, in-memory map, or mutex on A is invisible to B. Both can make a decision using stale state.

**Design response:** Use a shared, user-scoped Redis key and an atomic Lua-script operation for the state check/update. Both instances make the decision against the same Redis state. The script should own the atomic state transition; the application should perform SMTP delivery only after it receives an allowed result.

**Why this is better:** The coordination boundary moves from one Node.js process to infrastructure shared by all instances. This is a necessary property for horizontally scaled deployments.

**Important limitation:** Atomic Redis state does not make the database and SMTP provider part of one distributed transaction. A crash between the Redis operation and SMTP submission is still possible. A transactional outbox or durable queue is a possible next step for reliable email delivery.

### Challenge B — Duplicate requests are not the same as idempotent operations

A common approach is to reject any request that looks duplicated. That is not enough for real clients: network timeouts can cause legitimate retries, and a reverse proxy or browser can repeat a request without knowing whether the first attempt completed.

The intended behavior is idempotent at the business-operation level. For example, retrying a resend request should not create an unbounded stream of new challenges or bypass the resend policy. Repeating a verification after it has succeeded should not perform the state transition twice.

An idempotency key can be useful for request-level replay protection, but it is not interchangeable with a resend cooldown. A cooldown is a business rule; an idempotency key identifies repeated attempts of one logical request. Use both only when their separate semantics are needed.

### Challenge C — Temporary challenge data must not become permanent account state

The verification challenge is short-lived, while account verification is durable. Redis is a good fit for expiring challenge data; PostgreSQL is the source of truth for `account_status` and `email_verified_at`.

This separation means Redis expiration or a Redis restart should not turn a previously verified account back into an unverified account. Conversely, the presence of a Redis challenge must not be treated as proof that the email was verified.

### Challenge D — Email delivery is outside the database transaction

SMTP can reject a connection, time out, accept a message for later delivery, or deliver it to spam. A database transaction cannot guarantee an email reaches the recipient.

The service needs a clear outcome for each point of failure. At minimum, never mark the account verified before a valid challenge is accepted, never expose the OTP in an HTTP response, and provide a controlled way to request another message. For stronger reliability, implement an outbox and retry worker as a separate enhancement.

## 2. Verification-token / OTP security requirements

Check each item against the implementation. Do not mark an item complete based only on the architecture diagram.

- [ ] Generate challenges with a cryptographically secure random generator.
- [ ] Use sufficient entropy for the challenge format and limit online guessing attempts.
- [ ] Store a hash or keyed digest of a short OTP rather than plaintext. A keyed HMAC can reduce the risk of offline guessing if Redis data is exposed; keep the HMAC secret outside the database and source tree.
- [ ] Set an expiry on the Redis challenge key and validate expiry on the server.
- [ ] Make successful verification single-use. A replay must not produce another account-state transition.
- [ ] Apply a resend cooldown and per-account/per-IP rate limiting. Consider abuse from distributed IPs as well as one IP.
- [ ] Never include an OTP or token in application logs, analytics events, URLs, error messages, or API responses.
- [ ] Compare secrets in constant time where the comparison method and threat model require it.
- [ ] Normalize and validate email input consistently.
- [ ] Return generic responses where necessary to reduce account enumeration (for example, do not reveal whether an email address is registered or verified).
- [ ] Avoid sending unlimited emails to an address; account-level controls should be complemented with IP/device-level controls.
- [ ] Use HTTPS in deployed environments.

For a six-digit numeric OTP, the code space is limited. Expiry alone is not enough: the API must also enforce attempt limits, throttling, and single-use behavior. A high-entropy random token can be preferable when the UX permits a longer link-based token.

## 3. Redis and Lua safety checklist

- Use a dedicated namespace/prefix for authentication keys, such as `auth:...` (the exact project key should be documented from source).
- Scope verification state to a stable user identifier rather than only an email string, once the account exists.
- Set an explicit TTL; do not leave verification keys without expiry.
- Keep the Lua script short, deterministic, and focused on Redis state only.
- Validate all script arguments and use explicit return codes for allowed, cooldown, conflict, and invalid-state outcomes.
- Do not call SMTP or PostgreSQL from inside Lua.
- Ensure all keys used by one script are compatible with the Redis deployment. In Redis Cluster, multi-key scripts generally require keys in the same hash slot.
- Treat Redis timeouts and errors as infrastructure failures. Do not silently fall back to process-local state if the product depends on multi-instance coordination.
- Test simultaneous operations against one real Redis instance, not only mocked function calls.

A Lua script provides atomic execution on the Redis server. It does not by itself provide exactly-once email delivery, cross-database transactions, or protection from a malicious caller who can bypass the API and write directly to Redis.

## 4. PostgreSQL account-state requirements

The observed user data includes `account_status` and `email_verified_at`. The schema should define and enforce a clear account-state model.

Recommended invariants:

1. The normalized email has a database uniqueness constraint.
2. A user cannot have a non-null `email_verified_at` unless the account has completed the verification transition (unless the product explicitly models historical states differently).
3. The verification update is conditional and safe under retries. For example, update only the matching unverified user and handle an already-verified result deliberately.
4. Use parameterized queries or a safe query builder/ORM; never concatenate user input into SQL.
5. Use a transaction when a single operation changes multiple related database rows.
6. Do not store raw OTP values in the user table.

Illustrative state transition (values are examples; use the actual enum/check constraint in the schema):

```text
PENDING_VERIFICATION  -- valid challenge -->  ACTIVE / VERIFIED
```

Do not copy those status strings into code unless they match the values already defined by the project.

## 5. SMTP and email security

- Require TLS according to the SMTP provider's supported configuration.
- Store credentials in environment variables or a deployment secret manager.
- Use a dedicated sender identity and a domain configured with appropriate email-authentication records (SPF, DKIM, and DMARC) before production use.
- Use a neutral subject and clear email copy. Avoid including sensitive account details.
- Do not log SMTP authentication data or full message bodies containing verification secrets.
- Set connection and response timeouts; handle provider errors without leaking internal details to the API caller.
- Consider a retry policy with backoff. Avoid immediate infinite retries from an HTTP request handler.
- Monitor SMTP failures, bounces, and delivery-provider events where available.

For local development, a test SMTP mailbox or sandbox provider is safer than sending repeated test messages to real users. If Gmail SMTP is used, follow Google's current account/app-password requirements and keep the app password out of Git.

## 6. HTTP API behavior

The route suffix shown in the current discussion is `POST /resend-verification`. The exact verification route name and router prefix should be confirmed against source before publishing the endpoint contract.

For both verification and resend endpoints:

- Validate content type, request body shape, field lengths, and email syntax.
- Apply rate limiting before expensive work.
- Use appropriate status codes, but avoid response differences that reveal account existence.
- Return a stable error shape so clients can distinguish invalid input, expired challenge, throttling, and temporary service failure without receiving sensitive internals.
- Do not return stack traces, SQL errors, Redis keys, Lua source, SMTP responses, or secrets.
- Add request IDs/correlation IDs for tracing across logs, but never use the OTP itself as a trace identifier.

Example response shapes (illustrative only):

```json
{
  "success": true,
  "message": "If the account is eligible, a verification email will be sent."
}
```

```json
{
  "success": false,
  "code": "VERIFICATION_CODE_INVALID_OR_EXPIRED",
  "message": "The verification code is invalid or has expired."
}
```

Align status codes and property names with the actual API implementation. Do not reveal whether a particular email exists unless that disclosure is an intentional product decision.

## 7. Test scenarios worth keeping in the repository

| Test | Expected invariant |
|---|---|
| Valid challenge | Account becomes verified and `email_verified_at` is persisted. |
| Wrong challenge | Account remains unverified. |
| Expired challenge | Verification is rejected. |
| Replayed challenge | The second attempt cannot repeat the transition or side effects. |
| Resend during cooldown | The resend policy is enforced. |
| Two simultaneous resend requests | Redis/Lua coordinates the shared state; no conflicting challenge state is created. |
| Same resend retried after client timeout | Retry does not bypass policy or create uncontrolled side effects. |
| SMTP connection failure | Account is not incorrectly marked verified; error/retry path is controlled. |
| Redis unavailable | The endpoint fails safely; it does not claim distributed safety through a local-memory fallback. |
| PostgreSQL unavailable | Durable account update is not reported as successful. |
| Duplicate email registration | Database uniqueness remains correct under concurrent requests. |
| User already verified | API returns the documented idempotent/already-verified behavior. |
| Multiple application instances | Behavior is consistent regardless of which instance receives the request. |

Where possible, include integration tests with PostgreSQL and Redis containers or dedicated test instances. Unit tests alone cannot prove Redis script atomicity or real SMTP configuration.

## 8. Observability and operations

Useful metrics include:

- Verification email requests and SMTP send failures.
- Verification success, invalid-code, expired-code, and replay counts.
- Resend requests allowed, throttled, and rejected.
- Redis script latency and Redis connection errors.
- PostgreSQL query latency and failed verification updates.
- Number of accounts waiting for verification, measured without exposing email addresses.

Logs should contain a request/correlation ID, operation name, safe result code, and timing. Mask email addresses where appropriate. Never log OTPs, tokens, passwords, SMTP credentials, or full authentication headers.

## 9. Future improvements (not to be represented as completed)

1. **Transactional email outbox:** Persist the intent to send an email with the database change, then deliver asynchronously with retries.
2. **Dedicated queue/worker:** Move email delivery away from the latency-sensitive HTTP request path.
3. **Distributed rate limiting:** Combine account-level resend limits with IP/device-level abuse controls.
4. **Audit events:** Record security-relevant state changes without storing secrets.
5. **Metrics and alerts:** Alert on unusual resend spikes, verification failures, SMTP failures, and Redis errors.
6. **Integration and concurrency tests:** Exercise multiple application instances and race scenarios.
7. **Token lifecycle documentation:** If the project also issues access/refresh tokens, document their storage, rotation, expiry, revocation, and replay detection separately. Do not assume email-verification OTPs and session tokens are the same credential type.
8. **Deployment hardening:** HTTPS, secrets management, least-privilege database/Redis credentials, backups, and a tested incident-response process.

## 10. Key learning summary

This project is useful because it moves authentication beyond a simple “generate code and email it” implementation. The main engineering lessons are:

- Durable identity state belongs in the relational database; temporary challenge state belongs in an expiring store.
- A multi-instance API needs shared coordination. Local memory cannot enforce a global invariant.
- Redis Lua scripts can close a check-then-act race for Redis-backed state changes.
- Idempotency is about safe repeated operations, not only filtering duplicate requests.
- SMTP is an external side effect and must be treated as fallible.
- The happy path is only one part of authentication; retries, concurrency, partial failure, abuse prevention, and observability determine production quality.

The correct claim for the current repository is **production-oriented authentication design in progress** until the implementation, tests, and deployment controls have been verified end to end.
