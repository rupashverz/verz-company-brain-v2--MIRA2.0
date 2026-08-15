import Link from "next/link";
import { getAdminSession } from "@/lib/admin/guard";

/**
 * The admin console shell.
 *
 * Three top-level sections, and the split is the one decided with Rupash:
 *
 *   Assistants   everything about one assistant — its channels, prompt,
 *                tools, DATA SOURCES and sync status, activity. Per assistant,
 *                because once TIRA exists a global "Syncs" page cannot answer
 *                "whose?".
 *   People       the directory, roles and capabilities. Spans assistants:
 *                a person's role is not per-agent.
 *   Platform     only what is genuinely shared — the connections themselves,
 *                the database backup, the audit log, settings.
 *
 * Guarded here rather than in middleware.ts on purpose. Middleware runs on the
 * Edge runtime and would need its own database round trip per request to
 * resolve capabilities; doing it in the layout keeps one resolver
 * (employee_capabilities) as the only definition of who may do what.
 */
export const dynamic = "force-dynamic";

const NAV = [
  { href: "/admin", label: "Overview" },
  { href: "/admin/assistants", label: "Assistants" },
  { href: "/admin/people", label: "People" },
  { href: "/admin/roles", label: "Roles" },
  { href: "/admin/knowledge", label: "Knowledge" },
  { href: "/admin/models", label: "Models" },
  { href: "/admin/platform", label: "Platform" },
];

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const { email, isAdmin } = await getAdminSession();

  if (!isAdmin) {
    return (
      <main style={{ maxWidth: 620, margin: "80px auto", padding: "0 16px" }}>
        <h1 style={{ fontSize: 20 }}>Admin console</h1>
        <p style={{ color: "#555", lineHeight: 1.6 }}>
          {email
            ? `${email} doesn't have the Administration capability, so this console isn't available.`
            : "You need to sign in to reach the admin console."}
        </p>
        <p style={{ fontSize: 13, color: "#777" }}>
          If that looks wrong, whoever holds Administration can grant it under People.
        </p>
        <Link href="/" style={{ fontSize: 14 }}>
          ← Back to MIRA-Web
        </Link>
      </main>
    );
  }

  return (
    <div style={{ display: "flex", minHeight: "100vh", fontFamily: "system-ui, sans-serif" }}>
      <nav
        style={{
          width: 200,
          flexShrink: 0,
          borderRight: "1px solid #e5e5e5",
          padding: "24px 0",
          background: "#fafafa",
        }}
      >
        <div style={{ padding: "0 20px 20px", fontWeight: 600, fontSize: 15 }}>
          Company Brain
          <div style={{ fontWeight: 400, fontSize: 12, color: "#777", marginTop: 2 }}>admin</div>
        </div>
        {NAV.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            style={{
              display: "block",
              padding: "8px 20px",
              fontSize: 14,
              color: "#222",
              textDecoration: "none",
            }}
          >
            {item.label}
          </Link>
        ))}
        <div style={{ marginTop: 32, padding: "0 20px", fontSize: 12, color: "#888" }}>
          <Link href="/" style={{ color: "#888" }}>
            ← MIRA-Web
          </Link>
          <div style={{ marginTop: 12, wordBreak: "break-all" }}>{email}</div>
        </div>
      </nav>
      <main style={{ flex: 1, padding: "32px 40px", maxWidth: 1100 }}>{children}</main>
    </div>
  );
}
