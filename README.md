# Distributed Authentication Service

A production-grade, distributed authentication and email verification service built with Node.js, Express, PostgreSQL, Redis, and BullMQ.

The service provides secure account registration, rate-limited and atomic OTP challenge verification, multi-device session management with dual JWT tokens (short-lived access tokens and sliding refresh tokens), and resilient asynchronous email delivery using background workers.

---

## Key Highlights & Architectural Features

- **Distributed State Coordination:** Verification challenges, OTP lifecycle, and cooldown limits are coordinated in shared Redis state using atomic Lua scripts—guaranteeing zero race conditions even across multiple scaled horizontal Node.js application instances.
- **Asynchronous Queue Processing:** Verification emails are placed on a BullMQ Redis queue and sent asynchronously by dedicated workers, decoupling email provider latency (SMTP) from API response times.
- **Cryptographic Security:** 
  - Passwords hashed using `bcrypt` / Argon2id standards.
  - OTPs hashed and encrypted before storing in Redis with strict time-to-live (TTL).
  - Anti-enumeration design for registration and resend endpoints.
- **Full Session Management:**
  - Database-backed active session tracking in PostgreSQL (`auth.sessions`).
  - Sliding session idle timeout and absolute session expiration.
  - Targeted single-session logout or immediate global revocation (`logout-all`).

---

## Technology Stack

| Layer | Technology / Role |
|---|---|
| **Runtime & Framework** | Node.js (ES Modules), Express.js |
| **Primary Database** | PostgreSQL (Durable user accounts and session records) |
| **Distributed Cache & State** | Redis (Ephemeral OTP states, cooldowns, sliding sessions) |
| **Atomic Operations** | Redis Lua Scripting |
| **Task Queue & Workers** | BullMQ (Asynchronous worker queue for email delivery) |
| **Email Delivery** | Nodemailer (SMTP transport) |
| **Authentication & Tokens** | JSON Web Tokens (`jsonwebtoken`), `bcrypt` / cryptographic hashing |
| **Containerization** | Docker & Docker Compose |

---

## Project Structure

```text
distributed-auth-service/
├── README.md                           # Main documentation and run guide
├── ARCHITECTURE_AND_FLOWS.md           # In-depth architectural sequence flows
├── SECURITY_AND_ENGINEERING_NOTES.md   # Security design notes & race-condition mitigation
├── docker-compose.yml                  # Docker Compose configuration for Redis & Postgres
├── package.json                        # Root npm scripts helper
├── .gitignore                          # Git ignore rules
├── .dockerignore                       # Docker build ignore rules
├── .env.example                        # Template environment variables
└── server/
    ├── package.json                    # Application dependencies and execution scripts
    ├── Dockerfile                      # Node.js service container definition
    ├── server.js                       # HTTP server entry point
    ├── .env.example                    # Server environment variables template
    └── src/
        ├── app.js                      # Express application setup and routing
        ├── configs/                    # PostgreSQL pool, Redis client, and env validation
        ├── controllers/                # User authentication, verification, and logout handlers
        ├── middlewares/                # Access token and refresh token middleware
        ├── queues/                     # BullMQ verification email queue producer
        ├── workers/                    # BullMQ email worker process
        ├── services/                   # OTP service and Nodemailer SMTP service
        ├── redis-scripts/              # Atomic Lua scripts for Redis challenge state
        ├── schema/                     # SQL DDL schemas for users, auth sessions, and products
        └── utils/                      # Cryptographic helpers, token sign/verify, OTP logic
```

---

## API Routes & Endpoints

All authentication endpoints are mounted under `/api/auth`:

| Method | Endpoint | Description | Auth Required |
|---|---|---|---|
| `POST` | `/api/auth/register` | Register a new user account and queue initial verification email OTP | Public |
| `POST` | `/api/auth/verify-email` | Verify email address with 6-digit OTP code | Public |
| `POST` | `/api/auth/resend-otp` | Request a fresh OTP (enforces cooldown and rate limits via Redis Lua) | Public |
| `POST` | `/api/auth/login` | Authenticate user credentials, generate session, set refresh cookie | Public |
| `POST` | `/api/auth/refresh-token` | Rotate refresh token and issue a fresh access token | Refresh Cookie |
| `POST` | `/api/auth/logout` | Revoke current device session and clear refresh cookie | Bearer Token |
| `POST` | `/api/auth/logout-all` | Revoke all active sessions across all devices for user | Bearer Token |
| `GET` | `/api/auth/get-all-users` | Retrieve all registered users | Public |

---

## Step-by-Step Guide to Run Locally

### 1. Prerequisites
Ensure you have the following installed on your machine:
- [Node.js](https://nodejs.org/) (version 18.x or 20.x recommended)
- [Docker](https://www.docker.com/) & Docker Compose
- `git`

---

### 2. Clone the Repository

```bash
git clone https://github.com/Manvendrasingh1141/distributed-auth-service.git
cd distributed-auth-service
```

---

### 3. Start PostgreSQL and Redis Backing Services

Start the database and cache services using Docker Compose:

```bash
docker compose up -d
```

This starts:
- **Redis**: Running on `localhost:6379`
- **PostgreSQL**: Running on `localhost:5433` (mapped from container port 5432)
  - Database: `mydatabase`
  - User: `user`
  - Password: `postgres123`

To verify the containers are running:
```bash
docker compose ps
```

---

### 4. Initialize Database Schemas

Apply the PostgreSQL schemas (creates schemas `users` and `auth`):

```bash
# Apply users schema
docker exec -i postgres psql -U user -d mydatabase < server/src/schema/users/users.sql

# Apply auth sessions schema
docker exec -i postgres psql -U user -d mydatabase < server/src/schema/auth/auth.schema.sql
```

*(Optional: If using the products module: `docker exec -i postgres psql -U user -d mydatabase < server/src/schema/products/product.schema.sql`)*

---

### 5. Configure Environment Variables

Create the `.env` configuration file inside the `server/` directory:

```bash
cp server/.env.example server/.env
```

Review and edit `server/.env`:
```dotenv
PORT=3001
REDIS_URL=redis://localhost:6379
POSTGRES_URL=postgresql://user:postgres123@localhost:5433/mydatabase
JWT_SECRET=your_super_secret_jwt_key_here
OTP_PEPPER=7390f30c8aa369526027617c396fbcec00932bf41391a8305c6f9dfa532d2c48
OTP_ENCRYPTION_KEY=sXh2r6lgE50OmCOSoJixauAF1WltgBvFBqOKRq+2xzM=

# SMTP Configuration (e.g. Gmail App Password or Mailtrap)
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=your_email@gmail.com
SMTP_PASSWORD=your_email_app_password
MAIL_FROM="Authentication Service <your_email@gmail.com>"
```

> **Note for Gmail users:** Generate an **App Password** from your Google Account (Security -> 2-Step Verification -> App passwords) and paste it into `SMTP_PASSWORD`.

---

### 6. Install Dependencies

Install the Node.js dependencies for the server:

```bash
cd server
npm install
```

---

### 7. Run the Application

#### Terminal 1: Start the API Server
```bash
# In the server/ directory:
npm run dev

# Or from project root:
npm run dev
```
The server will start listening at: `http://localhost:3001`

#### Terminal 2: Start the Background Email Worker
Because verification emails are dispatched via BullMQ background jobs, run the email worker process in a separate terminal:
```bash
# In the server/ directory:
npm run worker

# Or in development mode with nodemon:
npm run worker:dev
```

---

## Testing the Flow

### 1. Register a User
```bash
curl -X POST http://localhost:3001/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{
    "full_name": "John Doe",
    "email": "johndoe@example.com",
    "password": "StrongPassword123!"
  }'
```
*The worker process will send an email with the 6-digit OTP.*

### 2. Verify Email with OTP
```bash
curl -X POST http://localhost:3001/api/auth/verify-email \
  -H "Content-Type: application/json" \
  -d '{
    "email": "johndoe@example.com",
    "otp": "123456"
  }'
```

### 3. Resend OTP (Rate-Limited / Cooldown protected)
```bash
curl -X POST http://localhost:3001/api/auth/resend-otp \
  -H "Content-Type: application/json" \
  -d '{
    "email": "johndoe@example.com"
  }'
```

### 4. Login
```bash
curl -i -X POST http://localhost:3001/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{
    "email": "johndoe@example.com",
    "password": "StrongPassword123!"
  }'
```
*Returns an access token in the response JSON and sets a secure `refreshToken` HTTP-only cookie.*

### 5. Refresh Access Token
```bash
curl -i -X POST http://localhost:3001/api/auth/refresh-token \
  -b "refreshToken=YOUR_REFRESH_COOKIE"
```

### 6. Logout
```bash
curl -i -X POST http://localhost:3001/api/auth/logout \
  -H "Authorization: Bearer YOUR_ACCESS_TOKEN"
```

---

## Documentation Map

- [Architecture and Flows](./ARCHITECTURE_AND_FLOWS.md) — Detailed sequence diagrams, multi-instance race mitigation, Redis coordination, and failure recovery.
- [Security and Engineering Notes](./SECURITY_AND_ENGINEERING_NOTES.md) — Comprehensive technical notes on Lua atomicity, cryptographic pepper/encryption, email delivery leases, and audit controls.

---

## License

This project is licensed under the [ISC License](server/package.json).
