/**
 * Shared server-side HTML layout and formatting helpers for the
 * FlashCart observability pages (Redis, BullMQ Workers, PostgreSQL).
 */

export const escapeHtml = (value) => {
    if (value === null || value === undefined) return "";
    return String(value).replace(/[&<>"']/g, (char) => {
        const entities = {
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;"
        };
        return entities[char];
    });
};

export const formatTimestamp = (value) => {
    if (!value) return "—";
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return escapeHtml(String(value));
    return escapeHtml(date.toISOString().replace("T", " ").replace(/\.\d{3}Z$/, " UTC"));
};

export const formatTtl = (seconds) => {
    if (seconds === -1) {
        return { label: "No expiry (-1)", tone: "neutral" };
    }
    if (seconds === -2 || seconds === null || seconds === undefined) {
        return { label: "Expired / Missing", tone: "danger" };
    }
    if (seconds <= 0) {
        return { label: `${seconds}s`, tone: "danger" };
    }

    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;

    const parts = [];
    if (days > 0) parts.push(`${days}d`);
    if (hours > 0) parts.push(`${hours}h`);
    if (mins > 0) parts.push(`${mins}m`);
    if (secs > 0 || parts.length === 0) parts.push(`${secs}s`);

    const tone = seconds <= 60 ? "warn" : "success";
    return { label: `${parts.join(" ")} (${seconds}s)`, tone };
};

export const renderBadge = (text, tone = "neutral") => {
    return `<span class="badge badge-${escapeHtml(tone)}">${escapeHtml(text)}</span>`;
};

export const renderStatCard = ({ label, value, hint }) => {
    return `
        <div class="stat-card">
            <div class="stat-label">${escapeHtml(label)}</div>
            <div class="stat-value">${escapeHtml(value)}</div>
            ${hint ? `<div class="stat-hint">${escapeHtml(hint)}</div>` : ""}
        </div>
    `;
};

export const renderAdminLayout = ({
    title,
    subtitle,
    activeTab,
    refreshUrl,
    content
}) => {
    const navItems = [
        { id: "redis", label: "Redis & TTL", href: "/admin/redis" },
        { id: "workers", label: "BullMQ Workers", href: "/admin/workers" },
        { id: "postgres", label: "PostgreSQL", href: "/admin/postgres" }
    ];

    const navHtml = navItems
        .map((item) => {
            const isActive = item.id === activeTab;
            return `<a class="nav-pill ${isActive ? "nav-pill-active" : ""}" href="${item.href}">${escapeHtml(item.label)}</a>`;
        })
        .join("");

    const renderedAt = new Date().toISOString().replace("T", " ").replace(/\.\d{3}Z$/, " UTC");

    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(title)} — FlashCart Inspector</title>
    <style>
        :root {
            --bg-page: #faf9f7;
            --bg-surface: #ffffff;
            --bg-subtle: #f5f4f0;
            --bg-hover: #f9f8f6;
            --border: #e6e4de;
            --border-strong: #d4d1c9;
            --text-primary: #18181b;
            --text-secondary: #52525b;
            --text-muted: #71717a;
            --accent: #d97757;
            --accent-bg: #fdf2ee;
            --accent-border: #f3cfc3;
            --success-text: #166534;
            --success-bg: #dcfce7;
            --warn-text: #92400e;
            --warn-bg: #fef3c7;
            --danger-text: #991b1b;
            --danger-bg: #fee2e2;
            --info-text: #1e40af;
            --info-bg: #dbeafe;
            --neutral-text: #3f3f46;
            --neutral-bg: #f4f4f5;
            --shadow-sm: 0 1px 2px rgba(24, 24, 27, 0.04);
            --radius: 12px;
            --radius-sm: 8px;
            --font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, Helvetica, Arial, sans-serif;
            --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
        }

        * {
            box-sizing: border-box;
        }

        body {
            margin: 0;
            background: var(--bg-page);
            color: var(--text-primary);
            font-family: var(--font-sans);
            font-size: 14px;
            line-height: 1.5;
            -webkit-font-smoothing: antialiased;
        }

        .topbar {
            position: sticky;
            top: 0;
            z-index: 20;
            background: rgba(255, 255, 255, 0.92);
            backdrop-filter: blur(8px);
            border-bottom: 1px solid var(--border);
        }

        .topbar-inner {
            max-width: 1320px;
            margin: 0 auto;
            padding: 12px 24px;
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 16px;
            flex-wrap: wrap;
        }

        .brand {
            display: flex;
            align-items: center;
            gap: 10px;
            font-weight: 600;
            font-size: 15px;
            letter-spacing: -0.01em;
            color: var(--text-primary);
            text-decoration: none;
        }

        .brand-mark {
            width: 28px;
            height: 28px;
            border-radius: 8px;
            background: var(--accent-bg);
            border: 1px solid var(--accent-border);
            color: var(--accent);
            display: inline-flex;
            align-items: center;
            justify-content: center;
            font-weight: 700;
            font-size: 13px;
        }

        .nav {
            display: flex;
            align-items: center;
            gap: 6px;
            background: var(--bg-subtle);
            padding: 4px;
            border-radius: 10px;
            border: 1px solid var(--border);
        }

        .nav-pill {
            padding: 6px 14px;
            border-radius: 7px;
            text-decoration: none;
            font-size: 13px;
            font-weight: 500;
            color: var(--text-secondary);
            transition: background 0.15s ease, color 0.15s ease;
        }

        .nav-pill:hover {
            color: var(--text-primary);
            background: rgba(255, 255, 255, 0.65);
        }

        .nav-pill-active {
            background: var(--bg-surface);
            color: var(--text-primary);
            box-shadow: var(--shadow-sm);
            border: 1px solid var(--border);
        }

        .topbar-meta {
            display: flex;
            align-items: center;
            gap: 12px;
        }

        .timestamp {
            font-family: var(--font-mono);
            font-size: 12px;
            color: var(--text-muted);
        }

        .btn {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 7px 13px;
            border-radius: var(--radius-sm);
            border: 1px solid var(--border-strong);
            background: var(--bg-surface);
            color: var(--text-primary);
            font-size: 13px;
            font-weight: 500;
            text-decoration: none;
            cursor: pointer;
            box-shadow: var(--shadow-sm);
        }

        .btn:hover {
            background: var(--bg-subtle);
        }

        .btn-accent {
            background: var(--text-primary);
            border-color: var(--text-primary);
            color: #ffffff;
        }

        .btn-accent:hover {
            background: #27272a;
        }

        .container {
            max-width: 1320px;
            margin: 0 auto;
            padding: 28px 24px 48px;
        }

        .page-header {
            display: flex;
            align-items: flex-end;
            justify-content: space-between;
            gap: 16px;
            margin-bottom: 22px;
            flex-wrap: wrap;
        }

        .page-title {
            margin: 0;
            font-size: 24px;
            font-weight: 600;
            letter-spacing: -0.02em;
        }

        .page-subtitle {
            margin: 4px 0 0;
            color: var(--text-secondary);
            font-size: 14px;
        }

        .stats-grid {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
            gap: 14px;
            margin-bottom: 22px;
        }

        .stat-card {
            background: var(--bg-surface);
            border: 1px solid var(--border);
            border-radius: var(--radius);
            padding: 16px 18px;
            box-shadow: var(--shadow-sm);
        }

        .stat-label {
            font-size: 12px;
            font-weight: 500;
            color: var(--text-muted);
            text-transform: uppercase;
            letter-spacing: 0.04em;
        }

        .stat-value {
            margin-top: 6px;
            font-size: 24px;
            font-weight: 600;
            letter-spacing: -0.02em;
            font-variant-numeric: tabular-nums;
        }

        .stat-hint {
            margin-top: 4px;
            font-size: 12px;
            color: var(--text-secondary);
            font-family: var(--font-mono);
        }

        .panel {
            background: var(--bg-surface);
            border: 1px solid var(--border);
            border-radius: var(--radius);
            box-shadow: var(--shadow-sm);
            margin-bottom: 20px;
            overflow: hidden;
        }

        .panel-header {
            padding: 14px 18px;
            border-bottom: 1px solid var(--border);
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 12px;
            flex-wrap: wrap;
            background: var(--bg-surface);
        }

        .panel-title {
            margin: 0;
            font-size: 15px;
            font-weight: 600;
            letter-spacing: -0.01em;
        }

        .panel-subtitle {
            font-size: 12px;
            color: var(--text-muted);
        }

        .filter-bar {
            display: flex;
            align-items: center;
            gap: 10px;
            flex-wrap: wrap;
            padding: 14px 18px;
            border-bottom: 1px solid var(--border);
            background: var(--bg-subtle);
        }

        .input, .select {
            padding: 7px 11px;
            border-radius: var(--radius-sm);
            border: 1px solid var(--border-strong);
            background: var(--bg-surface);
            color: var(--text-primary);
            font-size: 13px;
            font-family: var(--font-sans);
        }

        .input {
            min-width: 240px;
        }

        .chip-group {
            display: flex;
            align-items: center;
            gap: 6px;
            flex-wrap: wrap;
        }

        .chip {
            padding: 5px 10px;
            border-radius: 999px;
            border: 1px solid var(--border);
            background: var(--bg-surface);
            color: var(--text-secondary);
            text-decoration: none;
            font-size: 12px;
            font-weight: 500;
        }

        .chip:hover {
            border-color: var(--border-strong);
            color: var(--text-primary);
        }

        .chip-active {
            background: var(--accent-bg);
            border-color: var(--accent-border);
            color: var(--accent);
        }

        .table-wrap {
            width: 100%;
            overflow-x: auto;
        }

        table {
            width: 100%;
            border-collapse: collapse;
            text-align: left;
        }

        th {
            padding: 10px 16px;
            font-size: 11px;
            font-weight: 600;
            text-transform: uppercase;
            letter-spacing: 0.05em;
            color: var(--text-muted);
            background: var(--bg-subtle);
            border-bottom: 1px solid var(--border);
            white-space: nowrap;
        }

        td {
            padding: 12px 16px;
            border-bottom: 1px solid var(--border);
            vertical-align: top;
            font-size: 13px;
        }

        tr:last-child td {
            border-bottom: none;
        }

        tbody tr:hover {
            background: var(--bg-hover);
        }

        .mono {
            font-family: var(--font-mono);
            font-size: 12px;
            word-break: break-word;
        }

        .nowrap {
            white-space: nowrap;
        }

        .badge {
            display: inline-flex;
            align-items: center;
            padding: 2px 8px;
            border-radius: 999px;
            font-size: 11.5px;
            font-weight: 600;
            line-height: 1.4;
            white-space: nowrap;
        }

        .badge-success {
            color: var(--success-text);
            background: var(--success-bg);
        }

        .badge-warn {
            color: var(--warn-text);
            background: var(--warn-bg);
        }

        .badge-danger {
            color: var(--danger-text);
            background: var(--danger-bg);
        }

        .badge-info {
            color: var(--info-text);
            background: var(--info-bg);
        }

        .badge-neutral {
            color: var(--neutral-text);
            background: var(--neutral-bg);
        }

        .kv-table {
            width: 100%;
            border: 1px solid var(--border);
            border-radius: var(--radius-sm);
            overflow: hidden;
            background: var(--bg-page);
        }

        .kv-table td {
            padding: 6px 10px;
            border-bottom: 1px solid var(--border);
            font-family: var(--font-mono);
            font-size: 12px;
        }

        .kv-table tr:last-child td {
            border-bottom: none;
        }

        .kv-key {
            width: 180px;
            color: var(--text-secondary);
            font-weight: 600;
            background: var(--bg-subtle);
            white-space: nowrap;
        }

        pre.code-block {
            margin: 0;
            padding: 10px 12px;
            border-radius: var(--radius-sm);
            border: 1px solid var(--border);
            background: var(--bg-page);
            font-family: var(--font-mono);
            font-size: 12px;
            line-height: 1.45;
            overflow-x: auto;
            white-space: pre-wrap;
            word-break: break-word;
            max-width: 560px;
        }

        details summary {
            cursor: pointer;
            font-size: 12px;
            font-weight: 500;
            color: var(--text-secondary);
            user-select: none;
        }

        details summary:hover {
            color: var(--text-primary);
        }

        details[open] summary {
            margin-bottom: 8px;
        }

        .empty-state {
            padding: 40px 20px;
            text-align: center;
            color: var(--text-muted);
        }

        .alert-error {
            padding: 14px 18px;
            border-radius: var(--radius);
            background: var(--danger-bg);
            color: var(--danger-text);
            border: 1px solid #fecaca;
            margin-bottom: 20px;
            font-size: 13px;
        }
    </style>
</head>
<body>
    <header class="topbar">
        <div class="topbar-inner">
            <a class="brand" href="/admin/redis">
                <span class="brand-mark">FC</span>
                <span>FlashCart Inspector</span>
            </a>
            <nav class="nav" aria-label="Dashboard sections">
                ${navHtml}
            </nav>
            <div class="topbar-meta">
                <span class="timestamp">SSR · ${escapeHtml(renderedAt)}</span>
                <a class="btn" href="${escapeHtml(refreshUrl)}">↻ Refresh</a>
            </div>
        </div>
    </header>

    <main class="container">
        <div class="page-header">
            <div>
                <h1 class="page-title">${escapeHtml(title)}</h1>
                <p class="page-subtitle">${escapeHtml(subtitle)}</p>
            </div>
        </div>
        ${content}
    </main>
</body>
</html>`;
};
