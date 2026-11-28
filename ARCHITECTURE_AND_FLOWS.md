# Architecture and Authentication Flows

This document explains the architecture behind the authentication work and the reasoning for assigning different responsibilities to PostgreSQL, Redis, Express, and SMTP.

> **Implementation note:** The design below consolidates the decisions visible in the project discussion. Where the exact controller path, Redis key format, payload, or database method was not visible, the text describes the intended contract rather than inventing source-code details. Confirm those details against the current branch.

## 1. System boundaries

```mermaid
flowchart TB
    Client[Client application]
    subgraph API[Node.js application]
      Routes[Express routes]
      Validation[Validation / middleware]
      Controllers[Controllers]
      Services[Auth services]
      Mailer[SMTP mail service]
      RedisClient[Redis client]
      DbClient[PostgreSQL client]
    end
    Postgres[(PostgreSQL)]
    Redis[(Redis)]
    Provider[SMTP server / email provider]
    Inbox[Recipient mailbox]

    Client --> Routes --> Validation --> Controllers --> Services
    Services --> DbClient --> Postgres
    Services --> RedisClient --> Redis
    Services --> Mailer --> Provider --> Inbox
```

### Responsibility by component

| Component | Responsibility | Why it belongs here |
|---|---|---|
| Express routes | Declare HTTP method/path and connect to controller middleware. | Keeps URL wiring separate from business rules. |
| Controllers | Read request data, call a service, and return an HTTP response. | HTTP-specific behavior should not be duplicated in services. |
| Authentication services | Apply account, challenge, resend, and verification rules. | Keeps business invariants consistent across endpoints. |
| PostgreSQL | Persist the user and account verification state. | Account state must survive process restarts and Redis expiry. |
| Redis | Hold short-lived verification state and coordinate concurrent operations. | TTL and shared access work across multiple app instances. |
| Redis Lua script | Execute a related Redis decision/update atomically. | Prevents two instances from interleaving a read-then-write sequence. |
| SMTP mailer | Submit the verification email to an SMTP server. | Email transport is isolated from account-state logic. |

## 2. Durable state versus temporary state

The database is the source of truth for whether an account's email has been verified. The observed user-row output included fields such as:

- `id`
- `email`
- `account_status`
- `created_at`
- `email_verified_at`

The field names suggest a useful account lifecycle: a newly created account begins in a not-yet-verified state, and successful verification updates the account status and timestamp. Confirm the exact allowed `account_status` values and constraints in the SQL schema.

Redis is appropriate for temporary challenge state because verification challenges should expire. A Redis entry should not become the sole permanent record that an account is verified. Even if a Redis key expires or Redis is temporarily unavailable, the durable account state remains in PostgreSQL.

An illustrative key shape is:

```text
auth:email-verification:<user-id>
```

This is an example for documentation only; use the exact key prefix and fields from the current Lua script and Redis service. The key should be scoped to the account, and it should have a deliberate TTL.

## 3. Registration and first verification email

The intended lifecycle is:

```mermaid
sequenceDiagram
    autonumber
    participant U as User / Client
    participant API as Express API
    participant S as Auth Service
    participant DB as PostgreSQL
    participant R as Redis
    participant SMTP as SMTP Provider
    U->>API: Submit registration details
    API->>S: Validate and process registration
    S->>DB: Create account in unverified state
    DB-->>S: Persisted user
    S->>S: Generate a cryptographically secure challenge
    S->>R: Atomically create/coordinate challenge state
    R-->>S: State accepted or rejected by policy
    S->>SMTP: Send verification email
    SMTP-->>S: SMTP acceptance or error
    S-->>API: Registration/verification response
    API-->>U: Safe response (no secret challenge in response)
```

Important implementation rules:

1. Normalize email addresses consistently before applying uniqueness rules. Do not accidentally create separate accounts for equivalent normalized email values.
2. Use a database uniqueness constraint on the normalized email value; application-only checks are vulnerable to concurrent registration attempts.
3. Generate verification codes/tokens using a cryptographically secure random source in the application. A Lua script is for atomic Redis state transitions, not for generating cryptographic randomness.
4. Store only the minimum challenge data required. Prefer a keyed hash or secure hash of a short numeric OTP rather than storing the raw OTP in plaintext.
5. Apply an expiry and resend policy. The values `600` seconds for expiry and `60` seconds for cooldown in the README environment example are sample values, not verified project configuration.
6. Do not return the OTP in API responses or logs.

### SMTP failure is a real state transition

A successful database insert followed by a failed SMTP send can leave an unverified account without a delivered email. The API must have a defined retry/resend path and must not mark the account as verified merely because the SMTP request was attempted.

For stronger delivery reliability, a transactional outbox can be added later: write an email event to PostgreSQL in the same transaction as the account change, then let a worker retry delivery. Do not describe an outbox as implemented unless the repository contains it.

## 4. Verify-email flow

```mermaid
sequenceDiagram
    autonumber
    participant U as User / Client
    participant API as Express API
    participant S as Verification Service
    participant R as Redis
    participant DB as PostgreSQL
    U->>API: Submit email + OTP/token
    API->>S: Validate request shape
    S->>R: Read/validate challenge state
    R-->>S: Challenge state
    S->>S: Check match, expiry, and single-use rules
    alt Challenge is valid
        S->>DB: Update account status and email_verified_at
        DB-->>S: Commit result
        S->>R: Consume/delete challenge state
        S-->>API: Verification success
        API-->>U: Safe success response
    else Invalid, expired, or already consumed
        S-->>API: Controlled verification error
        API-->>U: Generic safe error response
    end
```

The ordering shown is conceptual. Redis and PostgreSQL do not share a transaction. The implementation must make retries safe if the database update succeeds but challenge cleanup fails, or if challenge consumption succeeds but the database write fails. A robust approach is to make the database transition idempotent, use a single-use challenge state transition, and define a recovery path for partial failures.

After a successful verification, PostgreSQL should remain authoritative: a verified account should still be recognized as verified after Redis keys expire or the API restarts.

## 5. Resend-verification flow

The route suffix explicitly shown during the code discussion was:

```js
router.post("/resend-verification", resendOtpController);
```

The full public path depends on where that router is mounted (for example, an `/api/auth` prefix). The controller should delegate challenge policy to a service rather than implementing all Redis and SMTP behavior inline.

```mermaid
sequenceDiagram
    autonumber
    participant U as User / Client
    participant A as API Instance A
    participant B as API Instance B
    participant R as Shared Redis
    participant SMTP as SMTP Provider

    par First request
        U->>A: POST resend-verification
        A->>R: Execute atomic Lua operation for user key
    and Duplicate/retry request
        U->>B: POST resend-verification
        B->>R: Execute same atomic operation for user key
    end
    R-->>A: Allow / deny according to current state
    R-->>B: Allow / deny according to updated state
    Note over A,B: Both instances coordinate through shared Redis, not local memory
    opt Request is allowed
        A->>SMTP: Submit verification email
        SMTP-->>A: Accepted / error
    end
    A-->>U: Safe response
```

The diagram illustrates the concurrency property, not a guarantee that a message is sent exactly once. Redis can atomically decide which request may update a key, but SMTP delivery is a separate external side effect. A process can crash after Redis accepts a state transition but before sending the email. For high-reliability delivery, use a durable outbox/queue and idempotent worker as a future enhancement.

## 6. Why Redis Lua was introduced

A naïve flow may do this:

```text
1. GET challenge key
2. If key is absent or cooldown has passed, SET challenge key
3. Send email
```

When two app instances run these commands at the same time, both may read the old state before either writes. This is a classic check-then-act race.

A Lua script can perform the relevant Redis reads, conditions, and writes as one atomic Redis operation. Redis does not interleave another command in the middle of a running script. This makes the script useful for enforcing a shared invariant across instances, provided every instance uses the same Redis deployment and the script's keys are valid for the Redis topology (for example, same hash slot when using Redis Cluster).

The script should be deliberately small and should validate its arguments. Keep key names, TTLs, return codes, and state transitions documented beside the script. It should not contain email delivery, database queries, or slow network work.

## 7. Idempotency versus simple duplicate suppression

These concepts are related but not identical:

- **Deduplication** detects repeated inputs/events and suppresses or filters duplicates.
- **Idempotency** means that repeating the same logical operation does not create additional unintended effects; the outcome remains consistent with one successful operation.

For example, a browser can retry `POST /resend-verification` because the first response timed out. A robust resend operation should not bypass the cooldown or issue multiple conflicting challenges simply because it was retried. The exact implementation may use a stable request/idempotency key, a user-scoped Redis state machine, or both. Do not claim an `Idempotency-Key` header is supported unless the API actually accepts and stores one.

Likewise, verifying an already verified account should have a defined, safe response and should not trigger duplicate side effects. This is especially important because clients, proxies, and users can retry requests.

## 8. Suggested service contracts

These names are conceptual; retain the actual function names used in the source code.

| Service operation | Contract |
|---|---|
| `createVerificationChallenge(user)` | Generate a secure challenge, store only protected challenge data, and assign an expiry. |
| `claimResendPermission(userId)` | Atomically check/update resend state in Redis and return a clear result code. |
| `sendVerificationEmail(email, challenge)` | Format and submit the email using SMTP; never log the challenge. |
| `verifyEmailChallenge(userId, submittedChallenge)` | Validate the challenge, expiry, and single-use condition, then update durable account state. |
| `consumeVerificationChallenge(userId)` | Remove or mark the challenge as used in a way that is safe under retries. |

A controller should translate service outcomes into HTTP status codes and safe response messages. It should not expose Redis internals, SQL errors, SMTP credentials, or stack traces.

## 9. Operational failure cases to design for

| Failure | Expected design response |
|---|---|
| Redis unavailable | Fail safely for operations that require shared challenge coordination; do not silently fall back to per-process memory and claim multi-instance safety. |
| PostgreSQL unavailable | Do not report a durable account-state change as successful. |
| SMTP unavailable | Preserve the unverified account state and provide a controlled retry/resend path. |
| Duplicate registration | Rely on database uniqueness and return a safe, non-enumerating response. |
| Simultaneous resend requests | Let the atomic Redis operation enforce one shared state transition/cooldown policy. |
| Expired OTP | Reject it and require a new challenge. |
| Replayed OTP | Reject after successful consumption, or return a safe idempotent already-verified result without repeating side effects. |
| App process restart | Durable account state remains in PostgreSQL; Redis TTL/state remains shared independently of the process. |

## 10. Learning outcomes

- How to separate HTTP routes, controllers, business services, persistence, and infrastructure clients.
- Why relational databases and Redis solve different state-management problems.
- How concurrent requests create race conditions even when application code appears sequential.
- How Lua scripts provide atomic operations inside Redis.
- Why multi-instance coordination must use shared infrastructure, not in-memory locks.
- How SMTP fits into an application workflow, and why message submission is not the same as guaranteed inbox delivery.
- Why retries and idempotency need to be designed into APIs rather than added after production incidents.
- Why a system with production-oriented design still needs failure-path tests, observability, and security review before it can be called production-ready.
