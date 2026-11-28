import pool from "../../configs/postgres.js";
import { redisClient } from "../../configs/redis.js";
import { emailQueue } from "../../queues/email.queue.js";
import {
    escapeHtml,
    formatTimestamp,
    formatTtl,
    renderAdminLayout,
    renderBadge,
    renderStatCard
} from "../../views/adminLayout.js";

const MAX_REDIS_KEYS = 300;

const parseRedisInfo = (rawInfo = "") => {
    const map = {};
    for (const line of rawInfo.split(/\r?\n/)) {
        if (!line || line.startsWith("#")) continue;
        const sep = line.indexOf(":");
        if (sep === -1) continue;
        map[line.slice(0, sep)] = line.slice(sep + 1);
    }
    return map;
};

const tryPrettyJson = (raw) => {
    if (typeof raw !== "string") return null;
    const trimmed = raw.trim();
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
    try {
        return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
        return null;
    }
};

const formatHashFieldValue = (field, value) => {
    const epochFields = new Set([
        "expires_at",
        "last_delivery_at",
        "started_at",
        "sent_at",
        "lock_until",
        "verification_lease_until"
    ]);

    if (epochFields.has(field) && /^\d{13}$/.test(String(value))) {
        const iso = new Date(Number(value)).toISOString().replace("T", " ").replace(/\.\d{3}Z$/, " UTC");
        return `${escapeHtml(value)} <span class="panel-subtitle">(${escapeHtml(iso)})</span>`;
    }

    const pretty = tryPrettyJson(value);
    if (pretty) {
        return `<pre class="code-block">${escapeHtml(pretty)}</pre>`;
    }

    return escapeHtml(value);
};

const renderRedisValueHtml = (type, value) => {
    if (value === null || value === undefined) {
        return `<span class="panel-subtitle">null</span>`;
    }

    if (type === "hash" && typeof value === "object") {
        const entries = Object.entries(value);
        if (!entries.length) return `<span class="panel-subtitle">(empty hash)</span>`;
        const rows = entries
            .map(([k, v]) => `
                <tr>
                    <td class="kv-key">${escapeHtml(k)}</td>
                    <td>${formatHashFieldValue(k, v)}</td>
                </tr>
            `)
            .join("");
        return `<table class="kv-table"><tbody>${rows}</tbody></table>`;
    }

    if (type === "string") {
        const pretty = tryPrettyJson(value);
        if (pretty) {
            return `<pre class="code-block">${escapeHtml(pretty)}</pre>`;
        }
        return `<pre class="code-block">${escapeHtml(value)}</pre>`;
    }

    if (type === "list" || type === "set") {
        const items = Array.isArray(value) ? value : [];
        if (!items.length) return `<span class="panel-subtitle">(empty ${escapeHtml(type)})</span>`;
        return `<pre class="code-block">${escapeHtml(JSON.stringify(items, null, 2))}</pre>`;
    }

    if (type === "zset") {
        const pairs = [];
        for (let i = 0; i < value.length; i += 2) {
            pairs.push({ member: value[i], score: value[i + 1] });
        }
        if (!pairs.length) return `<span class="panel-subtitle">(empty zset)</span>`;
        const rows = pairs
            .map((p) => `
                <tr>
                    <td class="kv-key">${escapeHtml(p.score)}</td>
                    <td>${escapeHtml(p.member)}</td>
                </tr>
            `)
            .join("");
        return `<table class="kv-table"><tbody>${rows}</tbody></table>`;
    }

    return `<pre class="code-block">${escapeHtml(JSON.stringify(value, null, 2))}</pre>`;
};

const scanRedisKeys = async (matchPattern) => {
    const keys = [];
    let cursor = "0";
    do {
        const [nextCursor, batch] = await redisClient.scan(
            cursor,
            "MATCH",
            matchPattern || "*",
            "COUNT",
            100
        );
        cursor = nextCursor;
        for (const k of batch) {
            keys.push(k);
            if (keys.length >= MAX_REDIS_KEYS) break;
        }
    } while (cursor !== "0" && keys.length < MAX_REDIS_KEYS);

    return keys.sort();
};

// ==========================================
// 1. REDIS INSPECTOR PAGE (SSR)
// ==========================================

export const renderRedisPage = async (req, res) => {
    const prefix = typeof req.query.prefix === "string" ? req.query.prefix.trim() : "all";
    const query = typeof req.query.q === "string" ? req.query.q.trim() : "";

    const patternMap = {
        all: "*",
        auth: "auth:*",
        bull: "bull:*",
        flashcart: "flashcart:*"
    };
    const activePrefix = Object.hasOwn(patternMap, prefix) ? prefix : "all";
    const matchPattern = query
        ? `*${query}*`
        : patternMap[activePrefix];

    try {
        const [infoServerRaw, infoMemoryRaw, infoClientsRaw, dbsize, scannedKeys] = await Promise.all([
            redisClient.info("server"),
            redisClient.info("memory"),
            redisClient.info("clients"),
            redisClient.dbsize(),
            scanRedisKeys(matchPattern)
        ]);

        const serverInfo = parseRedisInfo(infoServerRaw);
        const memoryInfo = parseRedisInfo(infoMemoryRaw);
        const clientsInfo = parseRedisInfo(infoClientsRaw);

        const filteredKeys = query && activePrefix !== "all"
            ? scannedKeys.filter((k) => k.startsWith(`${activePrefix}:`))
            : scannedKeys;

        let records = [];
        if (filteredKeys.length > 0) {
            const metaPipe = redisClient.pipeline();
            for (const key of filteredKeys) {
                metaPipe.type(key);
                metaPipe.ttl(key);
                metaPipe.pttl(key);
            }
            const metaResults = await metaPipe.exec();

            const valuePipe = redisClient.pipeline();
            const keyMetas = filteredKeys.map((key, idx) => {
                const type = metaResults[idx * 3]?.[1] || "none";
                const ttl = Number(metaResults[idx * 3 + 1]?.[1] ?? -2);
                const pttl = Number(metaResults[idx * 3 + 2]?.[1] ?? -2);

                if (type === "string") valuePipe.get(key);
                else if (type === "hash") valuePipe.hgetall(key);
                else if (type === "list") valuePipe.lrange(key, 0, 99);
                else if (type === "set") valuePipe.smembers(key);
                else if (type === "zset") valuePipe.zrange(key, 0, 99, "WITHSCORES");
                else valuePipe.get(key);

                return { key, type, ttl, pttl };
            });

            const valueResults = await valuePipe.exec();
            records = keyMetas.map((meta, idx) => ({
                ...meta,
                value: valueResults[idx]?.[1] ?? null
            }));
        }

        const expiringCount = records.filter((r) => r.ttl > 0).length;
        const persistentCount = records.filter((r) => r.ttl === -1).length;

        const prefixChips = [
            { id: "all", label: "All keys" },
            { id: "auth", label: "auth:*" },
            { id: "bull", label: "bull:*" },
            { id: "flashcart", label: "flashcart:*" }
        ]
            .map((chip) => {
                const isActive = chip.id === activePrefix;
                const href = `/admin/redis?prefix=${encodeURIComponent(chip.id)}${query ? `&q=${encodeURIComponent(query)}` : ""}`;
                return `<a class="chip ${isActive ? "chip-active" : ""}" href="${href}">${escapeHtml(chip.label)}</a>`;
            })
            .join("");

        const rowsHtml = records.length
            ? records
                .map((rec) => {
                    const ttlInfo = formatTtl(rec.ttl);
                    const typeTone = rec.type === "hash" ? "info" : rec.type === "string" ? "neutral" : "warn";
                    return `
                        <tr>
                            <td class="mono" style="min-width: 240px; max-width: 340px;">${escapeHtml(rec.key)}</td>
                            <td class="nowrap">${renderBadge(rec.type, typeTone)}</td>
                            <td class="nowrap">
                                ${renderBadge(ttlInfo.label, ttlInfo.tone)}
                                ${rec.pttl > 0 ? `<div class="panel-subtitle mono" style="margin-top:4px;">${escapeHtml(rec.pttl)} ms</div>` : ""}
                            </td>
                            <td>${renderRedisValueHtml(rec.type, rec.value)}</td>
                        </tr>
                    `;
                })
                .join("")
            : `<tr><td colspan="4" class="empty-state">No Redis keys matched this filter.</td></tr>`;

        const content = `
            <div class="stats-grid">
                ${renderStatCard({ label: "Total DB Keys", value: dbsize, hint: `Showing ${records.length} (cap ${MAX_REDIS_KEYS})` })}
                ${renderStatCard({ label: "Expiring Keys (TTL > 0)", value: expiringCount, hint: "Keys with active expiration" })}
                ${renderStatCard({ label: "Persistent Keys (TTL -1)", value: persistentCount, hint: "No expiry set" })}
                ${renderStatCard({ label: "Redis Memory", value: memoryInfo.used_memory_human || "—", hint: `v${serverInfo.redis_version || "?"} · ${clientsInfo.connected_clients || "?"} clients` })}
            </div>

            <section class="panel">
                <div class="panel-header">
                    <div>
                        <h2 class="panel-title">Keys, TTL &amp; Values</h2>
                        <div class="panel-subtitle">Non-blocking SCAN inspection on ${escapeHtml(redisClient.options?.host || "localhost")}:${escapeHtml(redisClient.options?.port || 6379)}</div>
                    </div>
                    <div class="chip-group">${prefixChips}</div>
                </div>

                <form class="filter-bar" method="GET" action="/admin/redis">
                    <input type="hidden" name="prefix" value="${escapeHtml(activePrefix)}" />
                    <input class="input" type="text" name="q" value="${escapeHtml(query)}" placeholder="Filter keys by substring (e.g. abf0f313, email-otp)..." />
                    <button class="btn btn-accent" type="submit">Filter</button>
                    ${query || activePrefix !== "all" ? `<a class="btn" href="/admin/redis">Clear</a>` : ""}
                </form>

                <div class="table-wrap">
                    <table>
                        <thead>
                            <tr>
                                <th>Key</th>
                                <th>Type</th>
                                <th>TTL</th>
                                <th>Value</th>
                            </tr>
                        </thead>
                        <tbody>${rowsHtml}</tbody>
                    </table>
                </div>
            </section>
        `;

        res.type("html").send(
            renderAdminLayout({
                title: "Redis Inspector",
                subtitle: "Live keys, remaining TTLs, and stored hash/string/list/set payloads",
                activeTab: "redis",
                refreshUrl: req.originalUrl,
                content
            })
        );
    } catch (error) {
        console.error("Admin Redis page error:", error);
        res.status(500).type("html").send(
            renderAdminLayout({
                title: "Redis Inspector",
                subtitle: "Live keys, remaining TTLs, and stored payloads",
                activeTab: "redis",
                refreshUrl: req.originalUrl,
                content: `<div class="alert-error">Failed to inspect Redis: ${escapeHtml(error.message)}</div>`
            })
        );
    }
};

// ==========================================
// 2. BULLMQ WORKERS PAGE (SSR)
// ==========================================

const JOB_STATE_TONE = {
    completed: "success",
    active: "info",
    waiting: "warn",
    delayed: "warn",
    failed: "danger",
    prioritized: "info"
};

export const renderWorkersPage = async (req, res) => {
    const requestedState = typeof req.query.state === "string" ? req.query.state.trim() : "all";
    const allowedStates = ["all", "active", "waiting", "delayed", "failed", "completed"];
    const activeState = allowedStates.includes(requestedState) ? requestedState : "all";

    try {
        const targetStates = activeState === "all"
            ? ["active", "waiting", "delayed", "failed", "completed"]
            : [activeState];

        const [counts, workers, jobs] = await Promise.all([
            emailQueue.getJobCounts("waiting", "active", "completed", "failed", "delayed", "paused"),
            emailQueue.getWorkers().catch(() => []),
            emailQueue.getJobs(targetStates, 0, 99, false)
        ]);

        const jobsWithState = await Promise.all(
            jobs.map(async (job) => {
                const state = await job.getState().catch(() => "unknown");
                return { job, state };
            })
        );

        jobsWithState.sort((a, b) => (b.job.timestamp || 0) - (a.job.timestamp || 0));

        const stateChips = allowedStates
            .map((st) => {
                const isActive = st === activeState;
                const countLabel = st === "all"
                    ? ""
                    : ` (${counts[st] ?? 0})`;
                return `<a class="chip ${isActive ? "chip-active" : ""}" href="/admin/workers?state=${encodeURIComponent(st)}">${escapeHtml(st)}${escapeHtml(countLabel)}</a>`;
            })
            .join("");

        const workersHtml = workers.length
            ? workers
                .map((w) => `
                    <tr>
                        <td class="mono">${escapeHtml(w.id || "—")}</td>
                        <td class="mono">${escapeHtml(w.name || "—")}</td>
                        <td class="mono">${escapeHtml(w.addr || "—")}</td>
                        <td class="mono">${escapeHtml(w.age ?? "—")}</td>
                        <td class="mono">${escapeHtml(w.idle ?? "—")}</td>
                    </tr>
                `)
                .join("")
            : `<tr><td colspan="5" class="empty-state">No active BullMQ worker clients reported right now.</td></tr>`;

        const jobsHtml = jobsWithState.length
            ? jobsWithState
                .map(({ job, state }) => {
                    const maxAttempts = job.opts?.attempts ?? "—";
                    const durationMs = job.finishedOn && job.processedOn
                        ? `${job.finishedOn - job.processedOn} ms`
                        : "—";

                    const resultHtml = job.returnvalue !== undefined && job.returnvalue !== null
                        ? `<pre class="code-block">${escapeHtml(JSON.stringify(job.returnvalue, null, 2))}</pre>`
                        : job.failedReason
                            ? `<div class="badge badge-danger">${escapeHtml(job.failedReason)}</div>`
                            : `<span class="panel-subtitle">Pending</span>`;

                    const stacktraceHtml = Array.isArray(job.stacktrace) && job.stacktrace.length
                        ? `
                            <details style="margin-top:8px;">
                                <summary>Stacktrace (${job.stacktrace.length})</summary>
                                <pre class="code-block">${escapeHtml(job.stacktrace.join("\n---\n"))}</pre>
                            </details>
                        `
                        : "";

                    return `
                        <tr>
                            <td class="nowrap">
                                <div class="mono"><strong>#${escapeHtml(job.id)}</strong></div>
                                <div class="panel-subtitle mono">${escapeHtml(job.name)}</div>
                            </td>
                            <td class="nowrap">${renderBadge(state, JOB_STATE_TONE[state] || "neutral")}</td>
                            <td class="nowrap mono">${escapeHtml(job.attemptsMade)} / ${escapeHtml(maxAttempts)}</td>
                            <td><pre class="code-block">${escapeHtml(JSON.stringify(job.data, null, 2))}</pre></td>
                            <td class="nowrap mono">
                                <div>Created: ${formatTimestamp(job.timestamp)}</div>
                                <div class="panel-subtitle">Processed: ${formatTimestamp(job.processedOn)}</div>
                                <div class="panel-subtitle">Finished: ${formatTimestamp(job.finishedOn)}</div>
                                <div class="panel-subtitle">Duration: ${escapeHtml(durationMs)}</div>
                            </td>
                            <td>
                                ${resultHtml}
                                ${stacktraceHtml}
                            </td>
                        </tr>
                    `;
                })
                .join("")
            : `<tr><td colspan="6" class="empty-state">No BullMQ jobs found in this state.</td></tr>`;

        const content = `
            <div class="stats-grid">
                ${renderStatCard({ label: "Queue", value: emailQueue.name, hint: `${workers.length} connected worker(s)` })}
                ${renderStatCard({ label: "Active / Waiting", value: `${counts.active ?? 0} / ${counts.waiting ?? 0}`, hint: `${counts.delayed ?? 0} delayed · ${counts.paused ?? 0} paused` })}
                ${renderStatCard({ label: "Completed Jobs", value: counts.completed ?? 0, hint: "Retained up to 24h" })}
                ${renderStatCard({ label: "Failed Jobs", value: counts.failed ?? 0, hint: "Retained up to 7d" })}
            </div>

            <section class="panel">
                <div class="panel-header">
                    <div>
                        <h2 class="panel-title">Connected Workers</h2>
                        <div class="panel-subtitle">Live BullMQ clients registered on queue "${escapeHtml(emailQueue.name)}"</div>
                    </div>
                </div>
                <div class="table-wrap">
                    <table>
                        <thead>
                            <tr>
                                <th>Client ID</th>
                                <th>Name</th>
                                <th>Address</th>
                                <th>Age (s)</th>
                                <th>Idle (s)</th>
                            </tr>
                        </thead>
                        <tbody>${workersHtml}</tbody>
                    </table>
                </div>
            </section>

            <section class="panel">
                <div class="panel-header">
                    <div>
                        <h2 class="panel-title">Queue Jobs &amp; Attempts</h2>
                        <div class="panel-subtitle">Newest first (showing up to 100 jobs)</div>
                    </div>
                    <div class="chip-group">${stateChips}</div>
                </div>
                <div class="table-wrap">
                    <table>
                        <thead>
                            <tr>
                                <th>Job</th>
                                <th>State</th>
                                <th>Attempts</th>
                                <th>Payload</th>
                                <th>Timestamps</th>
                                <th>Result / Error</th>
                            </tr>
                        </thead>
                        <tbody>${jobsHtml}</tbody>
                    </table>
                </div>
            </section>
        `;

        res.type("html").send(
            renderAdminLayout({
                title: "BullMQ Workers",
                subtitle: "Email verification queue depth, worker connections, attempt counts, and job results",
                activeTab: "workers",
                refreshUrl: req.originalUrl,
                content
            })
        );
    } catch (error) {
        console.error("Admin Workers page error:", error);
        res.status(500).type("html").send(
            renderAdminLayout({
                title: "BullMQ Workers",
                subtitle: "Email verification queue depth and job attempts",
                activeTab: "workers",
                refreshUrl: req.originalUrl,
                content: `<div class="alert-error">Failed to inspect BullMQ queue: ${escapeHtml(error.message)}</div>`
            })
        );
    }
};

// ==========================================
// 3. POSTGRESQL INSPECTOR PAGE (SSR)
// ==========================================

const ACCOUNT_STATUS_TONE = {
    active: "success",
    pending_verification: "warn",
    suspended: "danger",
    disabled: "neutral"
};

export const renderPostgresPage = async (req, res) => {
    const query = typeof req.query.q === "string" ? req.query.q.trim() : "";
    const statusFilter = typeof req.query.status === "string" ? req.query.status.trim() : "all";
    const allowedStatuses = ["all", "pending_verification", "active", "suspended", "disabled"];
    const activeStatus = allowedStatuses.includes(statusFilter) ? statusFilter : "all";

    try {
        const userConditions = [];
        const userParams = [];

        if (query) {
            userParams.push(`%${query}%`);
            userConditions.push(`(LOWER(email) LIKE LOWER($${userParams.length}) OR id::text LIKE $${userParams.length} OR LOWER(full_name) LIKE LOWER($${userParams.length}))`);
        }

        if (activeStatus !== "all") {
            userParams.push(activeStatus);
            userConditions.push(`account_status = $${userParams.length}`);
        }

        const userWhereClause = userConditions.length ? `WHERE ${userConditions.join(" AND ")}` : "";

        const [
            dbMetaResult,
            tablesResult,
            indexesResult,
            usersResult,
            sessionsResult,
            tokensResult
        ] = await Promise.all([
            pool.query(`
                SELECT
                    current_database() AS database_name,
                    current_user AS db_user,
                    pg_size_pretty(pg_database_size(current_database())) AS database_size,
                    version() AS server_version
            `),
            pool.query(`
                SELECT
                    schemaname,
                    relname AS table_name,
                    n_live_tup AS estimated_rows,
                    pg_size_pretty(pg_total_relation_size(relid)) AS total_size
                FROM pg_stat_user_tables
                ORDER BY schemaname, relname
            `),
            pool.query(`
                SELECT schemaname, tablename, indexname, indexdef
                FROM pg_indexes
                WHERE schemaname IN ('users', 'auth')
                ORDER BY schemaname, tablename, indexname
            `),
            pool.query(
                `SELECT
                    id,
                    full_name,
                    email,
                    account_status,
                    email_verified_at,
                    last_login_at,
                    created_at,
                    updated_at
                 FROM users.users
                 ${userWhereClause}
                 ORDER BY created_at DESC
                 LIMIT 100`,
                userParams
            ),
            pool.query(`
                SELECT
                    id,
                    user_id,
                    device_name,
                    status,
                    created_at,
                    last_used_at,
                    idle_expires_at,
                    absolute_expires_at,
                    revoked_at,
                    revoke_reason
                FROM auth.sessions
                ORDER BY created_at DESC
                LIMIT 50
            `),
            pool.query(`
                SELECT
                    id,
                    session_id,
                    left(token_hash, 12) || '...' AS token_hash_preview,
                    status,
                    issued_at,
                    expires_at,
                    consumed_at,
                    replaced_by_id
                FROM auth.refresh_tokens
                ORDER BY issued_at DESC
                LIMIT 50
            `)
        ]);

        const dbMeta = dbMetaResult.rows[0] || {};
        const pgVersionShort = (dbMeta.server_version || "").split(" on ")[0] || "PostgreSQL";

        const statusChips = allowedStatuses
            .map((st) => {
                const isActive = st === activeStatus;
                const href = `/admin/postgres?status=${encodeURIComponent(st)}${query ? `&q=${encodeURIComponent(query)}` : ""}`;
                return `<a class="chip ${isActive ? "chip-active" : ""}" href="${href}">${escapeHtml(st)}</a>`;
            })
            .join("");

        const usersRowsHtml = usersResult.rows.length
            ? usersResult.rows
                .map((u) => `
                    <tr>
                        <td class="mono">${escapeHtml(u.id)}</td>
                        <td>
                            <div><strong>${escapeHtml(u.full_name)}</strong></div>
                            <div class="mono panel-subtitle">${escapeHtml(u.email)}</div>
                        </td>
                        <td class="nowrap">${renderBadge(u.account_status, ACCOUNT_STATUS_TONE[u.account_status] || "neutral")}</td>
                        <td class="nowrap mono">${formatTimestamp(u.email_verified_at)}</td>
                        <td class="nowrap mono">${formatTimestamp(u.last_login_at)}</td>
                        <td class="nowrap mono">${formatTimestamp(u.created_at)}</td>
                    </tr>
                `)
                .join("")
            : `<tr><td colspan="6" class="empty-state">No users in users.users matched this filter.</td></tr>`;

        const tablesRowsHtml = tablesResult.rows.length
            ? tablesResult.rows
                .map((t) => `
                    <tr>
                        <td class="mono">${escapeHtml(t.schemaname)}.${escapeHtml(t.table_name)}</td>
                        <td class="mono">${escapeHtml(t.estimated_rows)}</td>
                        <td class="mono">${escapeHtml(t.total_size)}</td>
                    </tr>
                `)
                .join("")
            : `<tr><td colspan="3" class="empty-state">No user tables found.</td></tr>`;

        const indexesRowsHtml = indexesResult.rows.length
            ? indexesResult.rows
                .map((idx) => `
                    <tr>
                        <td class="mono nowrap">${escapeHtml(idx.schemaname)}.${escapeHtml(idx.tablename)}</td>
                        <td class="mono nowrap"><strong>${escapeHtml(idx.indexname)}</strong></td>
                        <td class="mono">${escapeHtml(idx.indexdef)}</td>
                    </tr>
                `)
                .join("")
            : `<tr><td colspan="3" class="empty-state">No indexes found.</td></tr>`;

        const sessionsRowsHtml = sessionsResult.rows.length
            ? sessionsResult.rows
                .map((s) => {
                    const tone = s.status === "active" ? "success" : s.status === "revoked" ? "danger" : "neutral";
                    return `
                        <tr>
                            <td class="mono">${escapeHtml(s.id)}</td>
                            <td class="mono">${escapeHtml(s.user_id)}</td>
                            <td class="nowrap">${renderBadge(s.status, tone)}</td>
                            <td>${escapeHtml(s.device_name || "—")}</td>
                            <td class="nowrap mono">${formatTimestamp(s.last_used_at)}</td>
                            <td class="nowrap mono">${formatTimestamp(s.idle_expires_at)}</td>
                            <td class="mono">${escapeHtml(s.revoke_reason || "—")}</td>
                        </tr>
                    `;
                })
                .join("")
            : `<tr><td colspan="7" class="empty-state">No rows in auth.sessions.</td></tr>`;

        const tokensRowsHtml = tokensResult.rows.length
            ? tokensResult.rows
                .map((t) => {
                    const tone = t.status === "active" ? "success" : t.status === "used" ? "info" : "danger";
                    return `
                        <tr>
                            <td class="mono">${escapeHtml(t.id)}</td>
                            <td class="mono">${escapeHtml(t.session_id)}</td>
                            <td class="mono">${escapeHtml(t.token_hash_preview)}</td>
                            <td class="nowrap">${renderBadge(t.status, tone)}</td>
                            <td class="nowrap mono">${formatTimestamp(t.issued_at)}</td>
                            <td class="nowrap mono">${formatTimestamp(t.consumed_at)}</td>
                            <td class="nowrap mono">${formatTimestamp(t.expires_at)}</td>
                        </tr>
                    `;
                })
                .join("")
            : `<tr><td colspan="7" class="empty-state">No rows in auth.refresh_tokens.</td></tr>`;

        const content = `
            <div class="stats-grid">
                ${renderStatCard({ label: "Database", value: dbMeta.database_name || "flashcart", hint: `${dbMeta.db_user || ""} · ${dbMeta.database_size || ""}` })}
                ${renderStatCard({ label: "users.users", value: usersResult.rows.length, hint: "Matching user rows (limit 100)" })}
                ${renderStatCard({ label: "auth.sessions", value: sessionsResult.rows.length, hint: "Latest 50 sessions" })}
                ${renderStatCard({ label: "Engine", value: pgVersionShort, hint: `${indexesResult.rows.length} indexes in users/auth` })}
            </div>

            <section class="panel">
                <div class="panel-header">
                    <div>
                        <h2 class="panel-title">users.users</h2>
                        <div class="panel-subtitle">Password hashes are omitted for security</div>
                    </div>
                    <div class="chip-group">${statusChips}</div>
                </div>

                <form class="filter-bar" method="GET" action="/admin/postgres">
                    <input type="hidden" name="status" value="${escapeHtml(activeStatus)}" />
                    <input class="input" type="text" name="q" value="${escapeHtml(query)}" placeholder="Search by email, name, or UUID..." />
                    <button class="btn btn-accent" type="submit">Search</button>
                    ${query || activeStatus !== "all" ? `<a class="btn" href="/admin/postgres">Clear</a>` : ""}
                </form>

                <div class="table-wrap">
                    <table>
                        <thead>
                            <tr>
                                <th>User ID</th>
                                <th>Name &amp; Email</th>
                                <th>Status</th>
                                <th>Verified At</th>
                                <th>Last Login</th>
                                <th>Created At</th>
                            </tr>
                        </thead>
                        <tbody>${usersRowsHtml}</tbody>
                    </table>
                </div>
            </section>

            <section class="panel">
                <div class="panel-header">
                    <div>
                        <h2 class="panel-title">auth.sessions &amp; auth.refresh_tokens</h2>
                        <div class="panel-subtitle">Latest authentication sessions and rotated refresh tokens (token hashes truncated)</div>
                    </div>
                </div>
                <div class="table-wrap">
                    <table>
                        <thead>
                            <tr>
                                <th>Session ID</th>
                                <th>User ID</th>
                                <th>Status</th>
                                <th>Device</th>
                                <th>Last Used</th>
                                <th>Idle Expires</th>
                                <th>Revoke Reason</th>
                            </tr>
                        </thead>
                        <tbody>${sessionsRowsHtml}</tbody>
                    </table>
                </div>
                <div class="table-wrap" style="border-top: 1px solid var(--border);">
                    <table>
                        <thead>
                            <tr>
                                <th>Token ID</th>
                                <th>Session ID</th>
                                <th>Hash Preview</th>
                                <th>Status</th>
                                <th>Issued At</th>
                                <th>Consumed At</th>
                                <th>Expires At</th>
                            </tr>
                        </thead>
                        <tbody>${tokensRowsHtml}</tbody>
                    </table>
                </div>
            </section>

            <section class="panel">
                <div class="panel-header">
                    <div>
                        <h2 class="panel-title">Tables &amp; Indexes</h2>
                        <div class="panel-subtitle">Schema metadata across Neon PostgreSQL</div>
                    </div>
                </div>
                <div class="table-wrap">
                    <table>
                        <thead>
                            <tr>
                                <th>Table</th>
                                <th>Estimated Rows</th>
                                <th>Total Size</th>
                            </tr>
                        </thead>
                        <tbody>${tablesRowsHtml}</tbody>
                    </table>
                </div>
                <div class="table-wrap" style="border-top: 1px solid var(--border);">
                    <table>
                        <thead>
                            <tr>
                                <th>Table</th>
                                <th>Index Name</th>
                                <th>Definition</th>
                            </tr>
                        </thead>
                        <tbody>${indexesRowsHtml}</tbody>
                    </table>
                </div>
            </section>
        `;

        res.type("html").send(
            renderAdminLayout({
                title: "PostgreSQL Explorer",
                subtitle: "Live Neon tables, users, sessions, refresh tokens, and index definitions",
                activeTab: "postgres",
                refreshUrl: req.originalUrl,
                content
            })
        );
    } catch (error) {
        console.error("Admin Postgres page error:", error);
        res.status(500).type("html").send(
            renderAdminLayout({
                title: "PostgreSQL Explorer",
                subtitle: "Live Neon tables and indexes",
                activeTab: "postgres",
                refreshUrl: req.originalUrl,
                content: `<div class="alert-error">Failed to query PostgreSQL: ${escapeHtml(error.message)}</div>`
            })
        );
    }
};
