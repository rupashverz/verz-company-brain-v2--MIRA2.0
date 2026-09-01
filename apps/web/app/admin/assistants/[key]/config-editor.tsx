"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { History, FlaskConical, Undo2, Lock, LockOpen } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Panel, Callout } from "@/components/ui/panel";
import { TableWrap, Table, THead, TBody, TR, TH, TD, Select } from "@/components/ui/table";
import { when, whenDate } from "@/lib/ui";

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
  // "stale" is COMPUTED in page.tsx, not stored: the recorded verdict is still
  // on the row, but the prompt it scored has moved. `recorded` keeps the
  // original, so a stale FAILURE keeps its red — softening that to amber would
  // read as an improvement nobody earned.
  eval_status: "untested" | "passed" | "failed" | "stale";
  recorded?: "untested" | "passed" | "failed";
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
 *
 * THIS WAS THE LAST SCREEN STILL DRAWING ITS OWN CHROME. It carried 43 inline
 * `style` objects and hand-rolled `btn()`/`h2`/`area` helpers — a private
 * design system, invisible to any grep for hex colours because every value was
 * already a CSS variable. **Using the token is not the same as using the
 * COMPONENT**: the buttons were the right orange and the wrong height, the
 * tables had no header row, and none of it had a focus ring. Built from
 * `Panel`, `Button`, `Badge` and the `Table` set now, like every other screen.
 */
export function ConfigEditor({
  assistantKey,
  assistantName,
  systemPrompt,
  introduction,
  promptSource,
  introductionSource,
  tools,
  permissions,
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
  /** 2.4.2.3 — every permission a tool may be gated on, from the table.
   *  Passed in rather than fetched here: this is a client component, and a
   *  hardcoded list would drift from `permissions` the first time one is
   *  added — which is exactly the drift the indirection exists to avoid. */
  permissions: Array<{ key: string; description: string | null }>;
  versions: PromptVersion[];
  dmPolicy: { mode: string; allowed: string[]; source: "database" | "environment" | "default" };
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
  // Deliberately excludes stale. This button reads "Put back the version that
  // passed", and revert_prompt copies target.system_prompt — which for a POINTER
  // version is NULL, so the click changes not one character of the prompt and
  // turns the banner green. Offering a version whose verdict cannot be tied to
  // any text is how a badge gets earned by a prompt that has moved since.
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
      return (
        <Badge tone="success">
          passed {v.eval_score}/{v.eval_total}
        </Badge>
      );
    if (v.eval_status === "failed")
      return (
        <Badge tone="danger">
          failed {v.eval_score}/{v.eval_total}
        </Badge>
      );
    if (v.eval_status === "stale")
      return (
        <Badge tone={v.recorded === "failed" ? "danger" : "warning"}>
          stale ({v.recorded ?? "recorded"} {v.eval_score}/{v.eval_total})
        </Badge>
      );
    return <Badge tone="neutral">untested</Badge>;
  };

  const sourceBadge = (source: string) => (
    <Badge
      tone={source === "database" ? "success" : "neutral"}
      title={
        source === "database"
          ? "Overridden here. Revert to built-in to go back to the version in the code."
          : "This is the built-in version from the code. Saving an edit creates an override."
      }
    >
      {source === "database" ? "edited here" : "built-in"}
    </Badge>
  );

  // The prompt and the introduction are the same control twice, so they share
  // one class rather than two style objects that can drift — and they had:
  // only one of them ever had a visible focus treatment.
  const editorClass =
    "w-full rounded-md border border-input bg-card p-3 font-mono text-xs leading-relaxed " +
    "outline-none focus-visible:ring-2 focus-visible:ring-brand/40";

  return (
    // `mt-10` matches the SectionHeader rhythm the rest of this page uses, and
    // `max-w-4xl` keeps the ~900px measure the old inline styles had: a prompt
    // textarea stretched across a 1600px shell is unreadable.
    <div className="mt-10 flex max-w-4xl flex-col gap-4">
      {error && <Callout tone="danger">{error}</Callout>}

      {/* ---- System prompt ---- */}
      <Panel
        title="System prompt"
        description={`How ${assistantName} thinks and what rules it follows — the service-credit distinction, the Lark formatting rules, when to say it does not know. This changes every answer, and a weakened prompt does not fail loudly; it just answers worse. Every save is kept.`}
        actions={
          <>
            {sourceBadge(promptSource)}
            {versions.length > 0 && (
              <Button size="sm" variant="ghost" onClick={() => setShowHistory(!showHistory)}>
                <History className="size-3.5" />
                {showHistory ? "Hide history" : `History (${versions.length})`}
              </Button>
            )}
          </>
        }
        bodyClassName="p-3"
      >
        <textarea
          value={prompt}
          rows={16}
          onChange={(e) => setPrompt(e.target.value)}
          spellCheck={false}
          aria-label="System prompt"
          className={editorClass}
        />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            disabled={!promptDirty || busy !== null}
            onClick={() => send({ action: "save_prompt", systemPrompt: prompt }, "prompt")}
          >
            {busy === "prompt" ? "Saving…" : "Save prompt"}
          </Button>
          {promptDirty && (
            <Button size="sm" variant="outline" onClick={() => setPrompt(systemPrompt)}>
              Discard
            </Button>
          )}
          {promptSource === "database" && !promptDirty && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => send({ action: "save_prompt", systemPrompt: null }, "prompt")}
              title="Clear the override and go back to the version in the code, which is known to work."
            >
              <Undo2 className="size-3.5" /> Revert to built-in
            </Button>
          )}
          {promptDirty && (
            <span className="text-xs text-muted-foreground">
              Unsaved. A test runs against a saved version.
            </span>
          )}
        </div>
      </Panel>

      {showHistory && versions.length > 0 && (
        <Panel title="Prompt history" count={versions.length}>
          <TableWrap flush>
            <Table>
              <THead>
                <tr>
                  <TH>When</TH>
                  <TH>Who</TH>
                  <TH>Size</TH>
                  <TH>Test</TH>
                  <TH className="text-right">Actions</TH>
                </tr>
              </THead>
              <TBody>
                {versions.map((v) => (
                  <TR key={v.id}>
                    <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                      {when(v.changed_at)}
                      {v.is_live && (
                        // Neutral, not brand. Measured in light mode: the brand
                        // badge is the Verz orange on its own muted tint, which
                        // comes out at 2.36:1 — below the 4.5:1 floor and worse
                        // than the plain bold text this replaced. The dot still
                        // carries the colour; the word carries the contrast.
                        <Badge tone="neutral" className="ml-2 font-semibold text-foreground">
                          live
                        </Badge>
                      )}
                    </TD>
                    <TD className="text-muted-foreground">{v.changed_by_name ?? "—"}</TD>
                    <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                      {v.system_prompt ? `${v.system_prompt.length} chars` : "reverted to built-in"}
                    </TD>
                    <TD className="whitespace-nowrap">{verdict(v)}</TD>
                    <TD className="whitespace-nowrap text-right">
                      {!v.is_live && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy !== null}
                          onClick={() => send({ action: "revert_prompt", versionId: v.id }, "prompt")}
                          title="Put this version's text back live. Its test result comes with it — the text is identical, so the verdict still applies."
                        >
                          make live
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy !== null}
                        onClick={() => runEval(v.id)}
                      >
                        <FlaskConical className="size-3.5" /> test
                      </Button>
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </TableWrap>
        </Panel>
      )}

      {/* ---- The prompt test ---- */}
      <Panel
        title="Prompt test"
        description="The nine v1 questions from the programme plan, run against a saved version of this prompt before it is judged by 126 people. It is the only detector there is for a prompt regression: nothing throws when a prompt gets worse, the answers just quietly stop being useful. Takes about six minutes and costs a few cents."
        actions={
          <Button
            size="sm"
            disabled={busy !== null || !liveVersion || promptDirty}
            onClick={() => liveVersion && runEval(liveVersion.id)}
            title={
              promptDirty
                ? "Save the prompt first — a test runs against a saved version, not against unsaved text."
                : "Run the nine v1 questions against the live prompt."
            }
          >
            <FlaskConical className="size-3.5" />
            {busy === "eval"
              ? `Testing… question ${evalProgress} of ${EVAL_QUESTION_IDS.length}`
              : "Test the live prompt"}
          </Button>
        }
        bodyClassName="p-3"
      >
        {liveVersion ? (
          <Callout
            tone={
              liveVersion.eval_status === "passed"
                ? "success"
                : liveVersion.eval_status === "failed"
                  ? "danger"
                  : "warning"
            }
          >
            <span>
              <strong>The live prompt </strong>
              {liveVersion.eval_status === "passed" && (
                <>
                  passed {liveVersion.eval_score}/{liveVersion.eval_total} on{" "}
                  {when(liveVersion.eval_ran_at)}.
                </>
              )}
              {liveVersion.eval_status === "failed" && (
                <>
                  FAILED {liveVersion.eval_score}/{liveVersion.eval_total} on{" "}
                  {when(liveVersion.eval_ran_at)}. It is answering questions
                  right now.
                </>
              )}
              {liveVersion.eval_status === "untested" && (
                <>has never been tested. It is answering questions right now.</>
              )}
              {lastGood && liveVersion.eval_status !== "passed" && (
                <Button
                  size="sm"
                  variant="outline"
                  className="ml-2"
                  disabled={busy !== null}
                  onClick={() => send({ action: "revert_prompt", versionId: lastGood.id }, "prompt")}
                >
                  <Undo2 className="size-3.5" /> Put back the version that passed (
                  {whenDate(lastGood.changed_at)})
                </Button>
              )}
            </span>
          </Callout>
        ) : (
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            No saved version yet — the built-in prompt from the code is in force. Save an edit to
            create a version that can be tested.
          </p>
        )}

        {/* The running tally while a run is in flight. Six minutes with no
            number moving is how somebody concludes the button did nothing and
            presses it again. */}
        {evalResults.length > 0 && (
          <p className="mt-2 text-[13px]">
            <strong className="tabular">
              {evalResults.filter((r) => r.passed).length}/{evalResults.length}
            </strong>{" "}
            passed{busy === "eval" ? " so far" : ""}.
          </p>
        )}
      </Panel>

      {evalResults.length > 0 && (
        <Panel title="Test run" count={`${evalResults.length}/${EVAL_QUESTION_IDS.length}`}>
          <TableWrap flush>
            <Table>
              <TBody>
                {evalResults.map((r) => (
                  <TR key={r.id}>
                    <TD className="w-16 align-top">
                      <Badge tone={r.passed ? "success" : "danger"}>
                        {r.passed ? "PASS" : "FAIL"}
                      </Badge>
                    </TD>
                    <TD className="align-top">
                      <div>{r.question}</div>
                      {!r.passed && (
                        <>
                          {/* The expectation, then the answer. A failing check on a
                              correct answer means the CHECK is wrong, and that has
                              happened three times here — showing only "FAIL" makes
                              the two indistinguishable. */}
                          <div className="mt-1 text-xs text-danger">expected: {r.why}</div>
                          <div className="mt-1 text-xs leading-relaxed text-muted-foreground">
                            {r.error ?? `${r.answer.slice(0, 300)}${r.answer.length > 300 ? "…" : ""}`}
                          </div>
                        </>
                      )}
                    </TD>
                    <TD className="w-20 whitespace-nowrap text-right align-top text-xs text-muted-foreground tabular">
                      {(r.latencyMs / 1000).toFixed(1)}s
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </TableWrap>
        </Panel>
      )}

      {/* ---- Introduction ---- */}
      <Panel
        title="Introduction"
        description={`Returned word for word when somebody asks who ${assistantName} is, rather than being paraphrased by the model — which would give a different answer each time and eventually drop the caveats about verifying important details.`}
        actions={sourceBadge(introductionSource)}
        bodyClassName="p-3"
      >
        <textarea
          value={intro}
          rows={8}
          onChange={(e) => setIntro(e.target.value)}
          spellCheck={false}
          aria-label="Introduction"
          className={editorClass}
        />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            disabled={!introDirty || busy !== null}
            onClick={() => send({ action: "save_introduction", introduction: intro }, "intro")}
          >
            {busy === "intro" ? "Saving…" : "Save introduction"}
          </Button>
          {introDirty && (
            <Button size="sm" variant="outline" onClick={() => setIntro(introduction)}>
              Discard
            </Button>
          )}
          {introductionSource === "database" && !introDirty && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() => send({ action: "save_introduction", introduction: null }, "intro")}
            >
              <Undo2 className="size-3.5" /> Revert to built-in
            </Button>
          )}
        </div>
      </Panel>

      {/* ---- Tools ---- */}
      <Panel
        title="Tools"
        count={`${tools.filter((t) => t.enabled).length}/${tools.length} on`}
        description="Each tool is gated by a permission, and a permission belongs to a capability. That indirection is what lets a new tool join an existing capability — every role that already holds it picks the tool up, and the Roles matrix does not need revisiting. Turning one off here removes it for everyone, whatever their role."
      >
        <TableWrap flush>
          <Table>
            <THead>
              <tr>
                <TH>Tool</TH>
                <TH>Permission</TH>
                <TH className="text-right">State</TH>
              </tr>
            </THead>
            <TBody>
              {tools.map((t) => (
                <TR key={t.tool_name}>
                  <TD className="font-mono text-xs">{t.tool_name}</TD>
                  {/* 2.4.2.3 — the gate, editable. It was rendered as text
                      for two months: the table was designed to be data and only
                      a migration could change it, which is escalation routes
                      (0180) all over again. Changing it here moves the tool for
                      EVERY role at once, because a permission belongs to a
                      capability and the roles matrix is downstream of both — so
                      the title says so rather than leaving it to be discovered. */}
                  <TD className="text-xs">
                    <Select
                      value={t.permission_key}
                      disabled={busy === `perm:${t.tool_name}`}
                      title={`Which permission gates ${t.tool_name}. Changing it changes who can reach the tool, for every role at once.`}
                      onChange={(e) =>
                        send(
                          { action: "remap_tool_permission", toolName: t.tool_name, permissionKey: e.target.value },
                          `perm:${t.tool_name}`
                        )
                      }
                    >
                      {/* The tool's CURRENT permission is offered even if it is
                          not in the list — a value that exists in the row and
                          not in the dropdown would silently reset on the next
                          save, and the person would never know they had changed
                          it. */}
                      {(permissions.some((p) => p.key === t.permission_key)
                        ? permissions
                        : [{ key: t.permission_key, description: null }, ...permissions]
                      ).map((p) => (
                        <option key={p.key} value={p.key}>
                          {p.key}
                        </option>
                      ))}
                    </Select>
                  </TD>
                  <TD className="w-28 text-right">
                    {/* The state is the LABEL, not a colour — the row reads
                        "enabled" or "off" for the same reason Badge carries a
                        word beside its dot. */}
                    <Button
                      size="sm"
                      variant={t.enabled ? "outline" : "secondary"}
                      className="min-w-[86px]"
                      disabled={busy === t.tool_name}
                      onClick={() => send({ action: "toggle_tool", toolName: t.tool_name }, t.tool_name)}
                      title={
                        t.enabled
                          ? `Turn ${t.tool_name} off for everyone, whatever their role.`
                          : `Turn ${t.tool_name} back on for every role that holds ${t.permission_key}.`
                      }
                    >
                      {busy === t.tool_name ? "…" : t.enabled ? "enabled" : "off"}
                    </Button>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </TableWrap>
      </Panel>

      {/* ---- DM policy ---- */}
      <Panel
        title="Direct messages"
        description={`Who may talk to ${assistantName} one-to-one in Lark. The reasoning is about witnesses rather than trust: these answers quote contract values and client contact details, and asked in a group they are visible to colleagues who would notice something being pulled that has no business being pulled. A DM has no such property.`}
        actions={
          dmPolicy.mode === "allowlist" ? (
            <Badge tone="success">
              <Lock className="size-3" /> restricted
            </Badge>
          ) : (
            <Badge tone="danger">
              <LockOpen className="size-3" /> open
            </Badge>
          )
        }
        bodyClassName="p-3"
      >
        <p className="text-[13px] leading-relaxed">
          {dmPolicy.mode === "allowlist" ? (
            <>
              {dmPolicy.allowed.length} person{dmPolicy.allowed.length === 1 ? "" : "s"} allowed.
              Everyone else is redirected to a group.
            </>
          ) : (
            <>Anyone in the tenant can DM {assistantName} privately.</>
          )}
        </p>
        <p className="mt-2 max-w-[72ch] text-xs leading-relaxed text-muted-foreground">
          <b>
            {dmPolicy.source === "database"
              ? "Currently set in the settings table"
              : dmPolicy.source === "environment"
                ? "Currently set by the environment"
                : "Not set anywhere"}
            .
          </b>{" "}
          Both places are read — the settings table first, the environment second — so a value in
          the table WINS over one in Vercel. This line exists because the screen used to read only
          the environment: with the list in the table it showed a red &ldquo;open&rdquo; badge while
          the allowlist was live, and the obvious fix — set it in Vercel — would have been silently
          ignored by the half that decides.{" "}
          <code>MIRA_DM_ALLOWED_OPEN_IDS</code> is not editable from this screen, deliberately. The list is Lark <code>open_id</code>s, which are scoped per app and cannot be
          typed from memory: the id on file for Rupash from a different app matches nobody here, so a
          text box would mostly be a way to lock yourself out of your own DMs. It moves here once the
          directory sync can offer real people to pick from, which needs the contacts data range
          widened.
        </p>
      </Panel>
    </div>
  );
}
