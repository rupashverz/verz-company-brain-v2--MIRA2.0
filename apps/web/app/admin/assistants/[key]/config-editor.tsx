"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

interface Tool {
  tool_name: string;
  permission_key: string;
  enabled: boolean;
}

interface PromptVersion {
  id: string;
  changed_at: string;
  changed_by_name: string | null;
  system_prompt: string | null;
  introduction: string | null;
}

/**
 * Editing what an assistant says and what it can reach.
 *
 * Three things Rupash asked to stop living in code: the system prompt, the
 * introduction, and which tools are on. All three change behaviour without
 * changing anything visible — a shortened prompt does not throw, a disabled
 * tool does not error, the answers just quietly get worse. So each control
 * says what the current state IS rather than only offering to change it, and
 * the prompt keeps a version trail.
 */
export function ConfigEditor({
  assistantKey,
  assistantName,
  systemPrompt,
  introduction,
  promptSource,
  introductionSource,
  tools,
  versions,
  dmPolicy,
}: {
  assistantKey: string;
  assistantName: string;
  systemPrompt: string;
  introduction: string;
  promptSource: "database" | "built-in";
  introductionSource: "database" | "built-in";
  tools: Tool[];
  versions: PromptVersion[];
  dmPolicy: { mode: string; allowed: string[] };
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [prompt, setPrompt] = useState(systemPrompt);
  const [intro, setIntro] = useState(introduction);
  const [showHistory, setShowHistory] = useState(false);

  const promptDirty = prompt !== systemPrompt;
  const introDirty = intro !== introduction;

  async function send(body: Record<string, unknown>, tag: string) {
    setBusy(tag);
    setError(null);
    try {
      const res = await fetch("/api/admin/assistants", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assistantKey, ...body }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  const h2: React.CSSProperties = { fontSize: 16, marginTop: 40, marginBottom: 6 };
  const sub: React.CSSProperties = { color: "#666", fontSize: 13, marginTop: 0, maxWidth: 720, lineHeight: 1.6 };
  const area: React.CSSProperties = {
    width: "100%",
    maxWidth: 900,
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    fontSize: 12,
    lineHeight: 1.6,
    padding: 12,
    border: "1px solid #ddd",
    borderRadius: 6,
    marginTop: 10,
  };
  const btn = (primary: boolean): React.CSSProperties => ({
    fontSize: 13,
    padding: "6px 16px",
    borderRadius: 4,
    border: primary ? "none" : "1px solid #ddd",
    background: primary ? "#111" : "#fff",
    color: primary ? "#fff" : "#555",
    cursor: "pointer",
  });
  const badge = (source: string) => (
    <span
      style={{ fontSize: 11, color: source === "database" ? "#0a7" : "#999", marginLeft: 8, fontWeight: 400 }}
      title={
        source === "database"
          ? "Overridden here. Revert to built-in to go back to the version in the code."
          : "This is the built-in version from the code. Saving an edit creates an override."
      }
    >
      {source === "database" ? "edited here" : "built-in"}
    </span>
  );

  return (
    <>
      {error && (
        <div style={{ color: "#b00", fontSize: 13, margin: "12px 0", maxWidth: 900 }}>{error}</div>
      )}

      {/* ---- System prompt ---- */}
      <h2 style={h2}>
        System prompt{badge(promptSource)}
      </h2>
      <p style={sub}>
        How {assistantName} thinks and what rules it follows — the service-credit distinction, the Lark
        formatting rules, when to say it does not know. This changes every answer, and a weakened prompt
        does not fail loudly; it just answers worse. Every save is kept below.
      </p>
      <textarea
        value={prompt}
        rows={16}
        onChange={(e) => setPrompt(e.target.value)}
        spellCheck={false}
        style={area}
      />
      <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 8 }}>
        <button
          disabled={!promptDirty || busy !== null}
          onClick={() => send({ action: "save_prompt", systemPrompt: prompt }, "prompt")}
          style={{ ...btn(true), opacity: promptDirty ? 1 : 0.4 }}
        >
          {busy === "prompt" ? "Saving…" : "Save prompt"}
        </button>
        {promptDirty && (
          <button onClick={() => setPrompt(systemPrompt)} style={btn(false)}>
            Discard
          </button>
        )}
        {promptSource === "database" && !promptDirty && (
          <button
            disabled={busy !== null}
            onClick={() => send({ action: "save_prompt", systemPrompt: null }, "prompt")}
            title="Clear the override and go back to the version in the code, which is known to work."
            style={btn(false)}
          >
            Revert to built-in
          </button>
        )}
        {versions.length > 0 && (
          <button onClick={() => setShowHistory(!showHistory)} style={{ ...btn(false), border: "none" }}>
            {showHistory ? "Hide" : `History (${versions.length})`}
          </button>
        )}
      </div>

      {showHistory && (
        <table style={{ borderCollapse: "collapse", marginTop: 14, fontSize: 12, maxWidth: 900 }}>
          <tbody>
            {versions.map((v) => (
              <tr key={v.id}>
                <td style={{ padding: "6px 12px 6px 0", borderTop: "1px solid #eee", color: "#666", whiteSpace: "nowrap" }}>
                  {v.changed_at.slice(0, 16).replace("T", " ")}
                </td>
                <td style={{ padding: "6px 12px", borderTop: "1px solid #eee", color: "#666" }}>
                  {v.changed_by_name ?? "—"}
                </td>
                <td style={{ padding: "6px 12px", borderTop: "1px solid #eee", color: "#888" }}>
                  {v.system_prompt ? `${v.system_prompt.length} chars` : "reverted to built-in"}
                </td>
                <td style={{ padding: "6px 0", borderTop: "1px solid #eee" }}>
                  <button
                    disabled={busy !== null}
                    onClick={() => send({ action: "save_prompt", systemPrompt: v.system_prompt }, "prompt")}
                    style={{ border: "none", background: "none", color: "#06c", cursor: "pointer", fontSize: 12 }}
                  >
                    restore
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {/* ---- Introduction ---- */}
      <h2 style={h2}>
        Introduction{badge(introductionSource)}
      </h2>
      <p style={sub}>
        Returned word for word when somebody asks who {assistantName} is, rather than being paraphrased
        by the model — which would give a different answer each time and eventually drop the caveats
        about verifying important details.
      </p>
      <textarea
        value={intro}
        rows={8}
        onChange={(e) => setIntro(e.target.value)}
        spellCheck={false}
        style={area}
      />
      <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
        <button
          disabled={!introDirty || busy !== null}
          onClick={() => send({ action: "save_introduction", introduction: intro }, "intro")}
          style={{ ...btn(true), opacity: introDirty ? 1 : 0.4 }}
        >
          {busy === "intro" ? "Saving…" : "Save introduction"}
        </button>
        {introDirty && (
          <button onClick={() => setIntro(introduction)} style={btn(false)}>
            Discard
          </button>
        )}
        {introductionSource === "database" && !introDirty && (
          <button
            disabled={busy !== null}
            onClick={() => send({ action: "save_introduction", introduction: null }, "intro")}
            style={btn(false)}
          >
            Revert to built-in
          </button>
        )}
      </div>

      {/* ---- Tools ---- */}
      <h2 style={h2}>Tools</h2>
      <p style={sub}>
        Each tool is gated by a permission, and a permission belongs to a capability. That indirection is
        what lets a new tool join an existing capability — every role that already holds it picks the tool
        up, and the Roles matrix does not need revisiting. Turning one off here removes it for{" "}
        <strong>everyone</strong>, whatever their role.
      </p>
      <table style={{ borderCollapse: "collapse", marginTop: 12 }}>
        <tbody>
          {tools.map((t) => (
            <tr key={t.tool_name}>
              <td
                style={{
                  padding: "8px 14px 8px 0",
                  borderTop: "1px solid #eee",
                  fontFamily: "ui-monospace, monospace",
                  fontSize: 12,
                }}
              >
                {t.tool_name}
              </td>
              <td style={{ padding: "8px 14px", borderTop: "1px solid #eee", color: "#666", fontSize: 12 }}>
                {t.permission_key}
              </td>
              <td style={{ padding: "8px 0", borderTop: "1px solid #eee" }}>
                <button
                  disabled={busy === t.tool_name}
                  onClick={() => send({ action: "toggle_tool", toolName: t.tool_name }, t.tool_name)}
                  style={{
                    fontSize: 12,
                    padding: "3px 12px",
                    borderRadius: 4,
                    border: "1px solid #ddd",
                    background: t.enabled ? "#fff" : "#111",
                    color: t.enabled ? "#0a7" : "#fff",
                    cursor: "pointer",
                    minWidth: 74,
                  }}
                >
                  {busy === t.tool_name ? "…" : t.enabled ? "enabled" : "off"}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {/* ---- DM policy ---- */}
      <h2 style={h2}>Direct messages</h2>
      <p style={sub}>
        Who may talk to {assistantName} one-to-one in Lark. The reasoning is about witnesses rather than
        trust: these answers quote contract values and client contact details, and asked in a group that
        is visible to colleagues who would notice something being pulled that has no business being
        pulled. A DM has no such property.
      </p>
      <div style={{ marginTop: 12, fontSize: 13 }}>
        {dmPolicy.mode === "allowlist" ? (
          <>
            <strong style={{ color: "#0a7" }}>Restricted</strong> — {dmPolicy.allowed.length} person
            {dmPolicy.allowed.length === 1 ? "" : "s"} allowed. Everyone else is redirected to a group.
          </>
        ) : (
          <>
            <strong style={{ color: "#b00" }}>Open</strong> — anyone in the tenant can DM{" "}
            {assistantName} privately.
          </>
        )}
        <div style={{ color: "#888", fontSize: 12, marginTop: 8, maxWidth: 720, lineHeight: 1.6 }}>
          Set by <code>MIRA_DM_ALLOWED_OPEN_IDS</code> in Vercel, not from this screen — deliberately.
          The list is Lark <code>open_id</code>s, which are scoped per app and cannot be typed from
          memory: the id on file for Rupash from a different app matches nobody here, so a text box would
          mostly be a way to lock yourself out of your own DMs. It moves here once the directory sync can
          offer real people to pick from, which needs the contacts data range widened.
        </div>
      </div>
    </>
  );
}
