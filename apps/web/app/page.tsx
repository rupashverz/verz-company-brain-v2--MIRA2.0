"use client";

import { useState } from "react";

/**
 * Minimal internal UI for smoke-testing the Company Brain during Phase 1/2 —
 * not a design deliverable. Looks up a client by their Laravel client id and
 * shows the same "client 360" payload /api/brain/client/:id returns, so you
 * can verify the Supabase schema + sync are working before Lark/Dify exist.
 */
export default function Home() {
  const [clientId, setClientId] = useState("");
  const [result, setResult] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function lookup() {
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const res = await fetch(`/api/brain/client/${encodeURIComponent(clientId)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Lookup failed");
      setResult(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  return (
    <main style={{ maxWidth: 720, margin: "48px auto", padding: "0 16px" }}>
      <h1 style={{ fontSize: 22 }}>Verz Company Brain — Client 360 (dev)</h1>
      <p style={{ color: "#555" }}>
        Enter a client UUID or Laravel client id to test the schema and API
        layer. Run <code>supabase/seed.sql</code> and try{" "}
        <code>00000000-0000-0000-0000-000000000001</code> (ABC Pte Ltd).
      </p>
      <div style={{ display: "flex", gap: 8 }}>
        <input
          value={clientId}
          onChange={(e) => setClientId(e.target.value)}
          placeholder="client id"
          style={{ flex: 1, padding: 8, fontSize: 14 }}
        />
        <button onClick={lookup} disabled={loading || !clientId} style={{ padding: "8px 16px" }}>
          {loading ? "Looking up…" : "Look up"}
        </button>
      </div>
      {error && <p style={{ color: "crimson" }}>{error}</p>}
      {result != null && (
        <pre
          style={{
            marginTop: 16,
            background: "#111",
            color: "#0f0",
            padding: 16,
            borderRadius: 8,
            overflowX: "auto",
            fontSize: 12,
          }}
        >
          {JSON.stringify(result, null, 2)}
        </pre>
      )}
    </main>
  );
}
