import Link from "next/link";
import { refusalMessage } from "@/lib/brain/refusals";
import { getAdminSession } from "@/lib/admin/guard";
import { Chat } from "./chat";
import { SignOut } from "./sign-out";

export const dynamic = "force-dynamic";

/**
 * MIRA-Web.
 *
 * Two things changed here, both on Rupash's instruction, and both because the
 * page was still the Phase-1 smoke test:
 *
 * 1. It was a Client-360 lookup form that required the exact company name —
 *    "which we may not remember". It is now the same chat MIRA offers in
 *    Lark: same endpoint, same reasoner, same tools, same permissions.
 *
 * 2. Access was a check that the email ended in @verzdesign.com. That is a
 *    different rule from the one governing Lark, so the same person could
 *    hold different access depending which door they used. It now resolves
 *    through the SAME identity and capability model — a signed-in visitor is
 *    matched to an employee (by any of their email addresses), and their
 *    capabilities decide what MIRA will look up for them.
 *
 * The domain check has not been deleted; it still runs in middleware as a
 * cheap first gate before any database work. It is no longer the ONLY gate.
 */
export default async function MiraWeb() {
  const { email, identity } = await getAdminSession();

  if (!identity.allowed) {
    return (
      <main style={{ maxWidth: 640, margin: "80px auto", padding: "0 16px", fontFamily: "system-ui, sans-serif" }}>
        <h1 style={{ fontSize: 20 }}>MIRA-Web</h1>
        {/* 15.0.8: one set of words, shared with the ask route and the Lark
            webhook. `email` is passed because HERE the useful fact is which
            identity was checked — someone signed in as the wrong account sees
            their own address in the sentence. The follow-up paragraph that used
            to sit below this is now part of the shared sentence, so the
            suspended case stops being the one refusal with no next step. */}
        <p style={{ color: "#555", lineHeight: 1.7, fontSize: 14 }}>
          {refusalMessage(identity.reason ?? "suspended", email)}
        </p>
        <SignOut />
      </main>
    );
  }

  const capabilities = [...identity.capabilities];

  return (
    <main
      style={{
        maxWidth: 780,
        margin: "0 auto",
        padding: "28px 16px",
        fontFamily: "system-ui, sans-serif",
        height: "100vh",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
        <div>
          <h1 style={{ fontSize: 20, margin: 0 }}>MIRA-Web</h1>
          <div style={{ fontSize: 12, color: "#888", marginTop: 2 }}>
            Maintenance Intelligence &amp; Records Assistant
          </div>
        </div>
        <div style={{ fontSize: 12, color: "#777", textAlign: "right" }}>
          {identity.capabilities.has("admin") && (
            <>
              <Link href="/admin">Admin</Link>
              {" · "}
            </>
          )}
          {email}
          <SignOut />
        </div>
      </header>

      {/* What this person can actually see, said outright. Someone who cannot
          reach pricing should know that before they wonder why an answer
          omitted it — a silent gap reads as MIRA being wrong. */}
      {capabilities.length < 7 && (
        <div style={{ fontSize: 11, color: "#999", marginTop: 8 }}>
          Your access covers: {capabilities.join(", ") || "nothing yet"}
        </div>
      )}

      <div style={{ flex: 1, minHeight: 0, marginTop: 16 }}>
        <Chat email={email} />
      </div>
    </main>
  );
}
