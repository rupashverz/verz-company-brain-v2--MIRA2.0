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
  eval_status: "untested" | "passed" | "failed";
  eval_score: number | null;
  eval_total: number | null;
  eval_ran_at: string | null;
  /** True for the version `assistants.system_prompt` currently came from. */
  is_live: boolean;
}

/** One question's verdict, as it comes back from the eval action. */
interface EvalResult {
  id: number;
  question: string;
  why: string;
  passed: boolean;
  answer: string;
  error: string | null;
  latencyMs: number;
}

/**
 * The nine v1 questions, by id. Their text lives server-side in
 * lib/brain/eval-suite.ts — this is only the loop counter, so the client never
 * holds a second copy of what counts as a correct answer.
 */
const EVAL_QUESTION_IDS = [1, 2, 3, 4, 5, 6, 7, 8, 9];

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
  const [evalResults, setEvalResults] = useState<EvalResult[]>([]);
  const [evalProgress, setEvalProgress] = useState<number | null>(null);

  const promptDirty = prompt !== systemPrompt;
  const introDirty = intro !== introduction;

  const liveVersion = versions.find((v) => v.is_live) ?? null;
  // The most recent version that actually passed, excluding the live one — the
  // thing to offer as a way back when the live prompt is failing or untested.
  const lastGood = versions.find((v) => v.eval_status === "passed" && !v.is_live) ?? null;

  async function post(body: Record<string, unknown>) {
    const res = await fetch("/api/admin/assistants", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ assistantKey, ...body }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
    return json;
  }

  async function send(body: Record<string, unknown>, tag: string) {
    setBusy(tag);
    setError(null);
    try {
      await post(body);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  /**
   * Run the nine v1 questions against a saved version, one request each.
   *
   * Sequential, not parallel. Nine concurrent tool loops would trip Moonshot's
   * rate limit, and the failover would then answer some questions on a
   * different model than others — which makes the score a measurement of the
   * rate limiter rather than of the prompt. Roughly six minutes; each answer
   * appears as it lands so it is not six minutes of nothing.
   */
  async function runEval(versionId: string) {
    setBusy("eval");
    setError(null);
    setEvalResults([]);
    const collected: EvalResult[] = [];
    try {
      for (const questionId of EVAL_QUESTION_IDS) {
        setEvalProgress(questionId);
        const r = (await post({ action: "eval_question", versionId, questionId })) as EvalResult;
        collected.push(r);
        setEvalResults([...collected]);
      }
      await post({ action: "eval_record", versionId, results: collected });
      router.refresh();
    } catch (e) {
      // A partial run is still worth recording — the questions that did answer
      // are real evidence, and a run that dies on question 7 leaving no trace
      // is how a flaky harness becomes a harness nobody trusts.
      setError(
        `${e instanceof Error ? e.message : String(e)} — ${collected.length}/${EVAL_QUESTION_IDS.length} questions completed`
      );
      if (collected.length) {
        await post({ action: "eval_record", versionId, results: collected }).catch(() => {});
        router.refresh();
      }
    } finally {
      setEvalProgress(null);
      setBusy(null);
    }
  }

  const h2: React.CSSProperties = { fontSize: 16, marginTop: 40, marginBottom: 6 };
  const sub: React.CSSProperties = { color: "hsl(var(--muted-foreground))", fontSize: 13, marginTop: 0, maxWidth: 720, lineHeight: 1.6 };
  const area: React.CSSProperties = {
    width: "100%",
    maxWidth: 900,
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    fontSize: 12,
    lineHeight: 1.6,
    padding: 12,
    border: "1px solid hsl(var(--input))",
    borderRadius: 6,
    marginTop: 10,
  };
  const btn = (primary: boolean): React.CSSProperties => ({
    fontSize: 13,
    padding: "6px 16px",
    borderRadius: 4,
    border: primary ? "none" : "1px solid hsl(var(--input))",
    background: primary ? "hsl(var(--brand))" : "hsl(var(--card))",
    color: primary ? "hsl(var(--brand-foreground))" : "hsl(var(--foreground))",
    cursor: "pointer",
  });
  /**
   * A version's test result in one cell.
   *
   * "untested" is rendered, not left blank. A blank cell reads as "fine";
   * the whole point of this column is that an untested prompt is a prompt
   * nobody has checked, which is a different and more common state than a
   * failing one.
   */
  const verdict = (v: PromptVersion) => {
    if (v.eval_status === "passed")
      return <span style={{ color: "hsl(var(--success))" }}>passed {v.eval_score}/{v.eval_total}</span>;
    if (v.eval_status === "failed")
      return <span style={{ color: "hsl(var(--danger))" }}>failed {v.eval_score}/{v.eval_total}</span>;
    return <span style={{ color: "hsl(var(--muted-foreground))" }}>untested</span>;
  };

  const badge = (source: string) => (
    <span
      style={{ fontSize: 11, color: source === "database" ? "hsl(var(--success))" : "hsl(var(--muted-foreground))", marginLeft: 8, fontWeight: 400 }}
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
        <div style={{ color: "hsl(var(--danger))", fontSize: 13, margin: "12px 0", maxWidth: 900 }}>{error}</div>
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
                <td style={{ padding: "6px 12px 6px 0", borderTop: "1px solid hsl(var(--border))", color: "hsl(var(--muted-foreground))", whiteSpace: "nowrap" }}>
                  {v.changed_at.slice(0, 16).replace("T", " ")}
                  {v.is_live && <strong style={{ color: "hsl(var(--foreground))", marginLeft: 6 }}>live</strong>}
                </td>
                <td style={{ padding: "6px 12px", borderTop: "1px solid hsl(var(--border))", color: "hsl(var(--muted-foreground))" }}>
                  {v.changed_by_name ?? "—"}
                </td>
                <td style={{ padding: "6px 12px", borderTop: "1px solid hsl(var(--border))", color: "hsl(var(--muted-foreground))" }}>
                  {v.system_prompt ? `${v.system_prompt.length} chars` : "reverted to built-in"}
                </td>
                <td style={{ padding: "6px 12px", borderTop: "1px solid hsl(var(--border))", whiteSpace: "nowrap" }}>
                  {verdict(v)}
                </td>
                <td style={{ padding: "6px 0", borderTop: "1px solid hsl(var(--border))", whiteSpace: "nowrap" }}>
                  {!v.is_live && (
                    <button
                      disabled={busy !== null}
                      onClick={() => send({ action: "revert_prompt", versionId: v.id }, "prompt")}
                      title="Put this version's text back live. Its test result comes with it — the text is identical, so the verdict still applies."
                      style={{ border: "none", background: "none", color: "hsl(var(--brand))", cursor: "pointer", fontSize: 12 }}
                    >
                      make live
                    </button>
                  )}
                  <button
                    disabled={busy !== null}
                    onClick={() => runEval(v.id)}
                    style={{ border: "none", background: "none", color: "hsl(var(--brand))", cursor: "pointer", fontSize: 12 }}
                  >
                    test
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {/* ---- The prompt test ---- */}
      <h2 style={{ ...h2, marginTop: 28 }}>Prompt test</h2>
      <p style={sub}>
        The nine v1 questions from the programme plan, run against a saved version of this prompt
        before it is judged by 126 people. It is the only detector there is for a prompt regression:
        nothing throws when a prompt gets worse, the answers just quietly stop being useful. Takes
        about six minutes and costs a few cents.
      </p>

      {liveVersion ? (
        <div
          style={{
            maxWidth: 900,
            marginTop: 10,
            padding: "10px 14px",
            borderRadius: 6,
            fontSize: 13,
            background:
              liveVersion.eval_status === "passed" ? "hsl(var(--success-muted))" : liveVersion.eval_status === "failed" ? "hsl(var(--danger-muted))" : "hsl(var(--warning-muted))",
            border: `1px solid ${
              liveVersion.eval_status === "passed"
                ? "hsl(var(--success) / 0.3)"
                : liveVersion.eval_status === "failed"
                  ? "hsl(var(--danger) / 0.3)"
                  : "hsl(var(--warning) / 0.4)"
            }`,
          }}
        >
          <strong>The live prompt </strong>
          {liveVersion.eval_status === "passed" && (
            <>
              passed {liveVersion.eval_score}/{liveVersion.eval_total} on{" "}
              {liveVersion.eval_ran_at?.slice(0, 16).replace("T", " ")}.
            </>
          )}
          {liveVersion.eval_status === "failed" && (
            <>
              FAILED {liveVersion.eval_score}/{liveVersion.eval_total} on{" "}
              {liveVersion.eval_ran_at?.slice(0, 16).replace("T", " ")}. It is answering questions right now.
            </>
          )}
          {liveVersion.eval_status === "untested" && (
            <>has never been tested. It is answering questions right now.</>
          )}
          {lastGood && liveVersion.eval_status !== "passed" && (
            <>
              {" "}
              <button
                disabled={busy !== null}
                onClick={() => send({ action: "revert_prompt", versionId: lastGood.id }, "prompt")}
                style={{ ...btn(false), marginLeft: 8, fontSize: 12, padding: "3px 10px" }}
              >
                Put back the version that passed ({lastGood.changed_at.slice(0, 10)})
              </button>
            </>
          )}
        </div>
      ) : (
        <p style={{ ...sub, marginTop: 10 }}>
          No saved version yet — the built-in prompt from the code is in force. Save an edit to create
          a version that can be tested.
        </p>
      )}

      <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10 }}>
        <button
          disabled={busy !== null || !liveVersion || promptDirty}
          onClick={() => liveVersion && runEval(liveVersion.id)}
          title={
            promptDirty
              ? "Save the prompt first — a test runs against a saved version, not against unsaved text."
              : "Run the nine v1 questions against the live prompt."
          }
          style={{ ...btn(true), opacity: busy !== null || !liveVersion || promptDirty ? 0.4 : 1 }}
        >
          {busy === "eval"
            ? `Testing… question ${evalProgress} of ${EVAL_QUESTION_IDS.length}`
            : "Test the live prompt"}
        </button>
        {evalResults.length > 0 && busy !== "eval" && (
          <span style={{ fontSize: 13, color: "hsl(var(--foreground))" }}>
            {evalResults.filter((r) => r.passed).length}/{evalResults.length} passed
          </span>
        )}
      </div>

      {evalResults.length > 0 && (
        <table style={{ borderCollapse: "collapse", marginTop: 14, fontSize: 12, maxWidth: 900 }}>
          <tbody>
            {evalResults.map((r) => (
              <tr key={r.id}>
                <td style={{ padding: "6px 10px 6px 0", borderTop: "1px solid hsl(var(--border))", verticalAlign: "top" }}>
                  <span style={{ color: r.passed ? "hsl(var(--success))" : "hsl(var(--danger))", fontWeight: 600 }}>
                    {r.passed ? "PASS" : "FAIL"}
                  </span>
                </td>
                <td style={{ padding: "6px 10px", borderTop: "1px solid hsl(var(--border))", verticalAlign: "top" }}>
                  <div style={{ color: "hsl(var(--foreground))" }}>{r.question}</div>
                  {!r.passed && (
                    <>
                      {/* The expectation, then the answer. A failing check on a
                          correct answer means the CHECK is wrong, and that has
                          happened three times here — showing only "FAIL" makes
                          the two indistinguishable. */}
                      <div style={{ color: "hsl(var(--danger))", marginTop: 4 }}>expected: {r.why}</div>
                      <div style={{ color: "hsl(var(--muted-foreground))", marginTop: 4 }}>
                        {r.error ?? `${r.answer.slice(0, 300)}${r.answer.length > 300 ? "…" : ""}`}
                      </div>
                    </>
                  )}
                </td>
                <td
                  style={{ padding: "6px 0", borderTop: "1px solid hsl(var(--border))", color: "hsl(var(--muted-foreground))", whiteSpace: "nowrap", verticalAlign: "top" }}
                >
                  {(r.latencyMs / 1000).toFixed(1)}s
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
                  borderTop: "1px solid hsl(var(--border))",
                  fontFamily: "ui-monospace, monospace",
                  fontSize: 12,
                }}
              >
                {t.tool_name}
              </td>
              <td style={{ padding: "8px 14px", borderTop: "1px solid hsl(var(--border))", color: "hsl(var(--muted-foreground))", fontSize: 12 }}>
                {t.permission_key}
              </td>
              <td style={{ padding: "8px 0", borderTop: "1px solid hsl(var(--border))" }}>
                <button
                  disabled={busy === t.tool_name}
                  onClick={() => send({ action: "toggle_tool", toolName: t.tool_name }, t.tool_name)}
                  style={{
                    fontSize: 12,
                    padding: "3px 12px",
                    borderRadius: 4,
                    border: "1px solid hsl(var(--input))",
                    background: t.enabled ? "hsl(var(--card))" : "hsl(var(--foreground))",
                    color: t.enabled ? "hsl(var(--success))" : "hsl(var(--card))",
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
            <strong style={{ color: "hsl(var(--success))" }}>Restricted</strong> — {dmPolicy.allowed.length} person
            {dmPolicy.allowed.length === 1 ? "" : "s"} allowed. Everyone else is redirected to a group.
          </>
        ) : (
          <>
            <strong style={{ color: "hsl(var(--danger))" }}>Open</strong> — anyone in the tenant can DM{" "}
            {assistantName} privately.
          </>
        )}
        <div style={{ color: "hsl(var(--muted-foreground))", fontSize: 12, marginTop: 8, maxWidth: 720, lineHeight: 1.6 }}>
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
