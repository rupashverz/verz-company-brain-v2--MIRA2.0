import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi } from "@/lib/admin/guard";
import { answerQuestion } from "@/lib/brain/reasoner";
import { unrestrictedSecurityContext } from "@/lib/brain/security-context";
import { getPromptVersion } from "@/lib/brain/assistant-config";
import { buildEvalQuestions, fixtureTickets, readFixtureDates, EVAL_CLIENT_ID } from "@/lib/brain/eval-suite";
// Side-effect import: reasoners.ts calls registerReasoner() for every real
// reasoner at module load. registeredReasonerKeys() below reads that same
// registry, so this import must run before save_agent_settings validates
// against it — 0110's own header names the registry in lib/brain/reasoners.ts
// as the ONE place the valid set lives, deliberately uncopied into a DB CHECK.
import "@/lib/brain/reasoners";
import { registeredReasonerKeys } from "@/lib/brain/reasoner-interface";

export const dynamic = "force-dynamic";
// `eval_question` runs one real model call with a full tool loop — 40-70s
// against Moonshot. Every other action here is a single database write, so this
// ceiling exists entirely for that one branch. Running the whole nine-question
// suite in one request would need ~9 minutes and is why the console drives it a
// question at a time.
export const maxDuration = 120;

/**
 * POST /api/admin/assistants — per-assistant administration.
 *
 * Currently the group registry. Kept as one route keyed by `action` rather than
 * a route per noun, matching /api/admin/people and /api/admin/roles: the guard,
 * the audit call and the error shape are the parts worth not rewriting, and
 * they are identical whatever the action is.
 *
 * Every branch writes an audit row. Who let MIRA into which client-facing
 * conversation is exactly the question somebody asks months later, and
 * `decided_by` on the row only answers it for the current state — not for the
 * approval that was granted and then revoked.
 */
export async function POST(req: NextRequest) {
  // One gate for every admin route, carrying the capability check AND the
  // cross-site check the console never had (§2.10.1.3, §2.10.1.6). Written once
  // so a route added later cannot ship a subtly different version of either.
  const guard = await requireAdminApi(req);
  if ("response" in guard) return guard.response;
  const { session } = guard;

  const body = (await req.json()) as {
    action?: string;
    assistantKey?: string;
    chatId?: string;
    // 2.4.3.2 — the door to pause or resume. Named separately from `key`
    // because this route already carries an assistantKey and a chatId, and a
    // third bare `key` would be ambiguous at every call site.
    channelKey?: string;
    // 2.4.1.1 — the agent's own identity. `key` is deliberately absent: 0191
    // asserts it can never become writable through this path.
    status?: string;
    systemPrompt?: string | null;
    introduction?: string | null;
    toolName?: string;
    // 2.4.2.3 — the permission a tool is gated on. Separate from `toolName`
    // because a remap names both, and reusing one field for two identifiers is
    // how the wrong one ends up in a WHERE.
    permissionKey?: string;
    // 2.4.5.4 — which connection to link or unlink.
    connectionKey?: string;
    name?: string;
    description?: string;
    copyToolsFrom?: string | null;
    roleKeys?: string[];
    roleKey?: string;
    departmentKey?: string;
    preferredTier?: string | null;
    fallbackTier?: string | null;
    taskCeilingTier?: string | null;
    reasonerKey?: string | null;
    versionId?: string;
    questionId?: number;
    results?: Array<{ id: number; passed: boolean; answer?: string; [k: string]: unknown }>;
  };

  const { action, assistantKey, chatId } = body;
  if (!assistantKey) {
    return NextResponse.json({ error: "assistantKey is required" }, { status: 400 });
  }

  const supabase = supabaseService();
  const actorId = session.identity.employee?.id ?? session.email ?? "unknown-admin";

  // ---- Creating an assistant ------------------------------------------------
  //
  // The whole design claim, exercised: "there may be many such agents in future
  // like MIRA, TIRA etc." If this needed a migration or a new route file, the
  // claim was decoration. It needs neither — everything per-assistant is keyed
  // by assistant_key, and /admin/assistants/[key] renders whatever exists.
  if (action === "create_assistant") {
    const name = (body.name ?? "").trim();
    if (!name) return NextResponse.json({ error: "A name is required" }, { status: 400 });
    if (!/^[a-z0-9_]+$/.test(assistantKey)) {
      return NextResponse.json({ error: "The derived key must be lowercase letters, digits and underscores." }, { status: 400 });
    }

    // Insert + channel + optional tool copy + role links + audit, one
    // transaction (0076/0078) — a crash between the insert and the role links
    // used to leave an assistant that exists but is reachable by nobody.
    //
    // 16.F.18 (0160): p_department_key passed explicitly from the console's
    // own field, not left to the SQL default. The default exists as a floor
    // for any caller that predates this change — there are none today — the
    // same relationship BRAIN_LLM_PROVIDER has to the model registry.
    const { data: rpcResult, error: insErr } = await supabase.rpc("admin_assistants_create", {
      p_key: assistantKey,
      p_name: name,
      p_description: body.description || null,
      p_copy_tools_from: body.copyToolsFrom || null,
      p_role_keys: body.roleKeys ?? [],
      p_actor_type: "employee",
      p_actor_id: actorId,
      p_department_key: body.departmentKey || "maintenance",
    });
    if (insErr) {
      if (insErr.code === "23505") {
        return NextResponse.json({ error: `An assistant with key "${assistantKey}" already exists.` }, { status: 409 });
      }
      return NextResponse.json({ error: insErr.message }, { status: 400 });
    }
    void rpcResult;
    return NextResponse.json({ ok: true, key: assistantKey });
  }

  if (action === "toggle_role") {
    const roleKey = body.roleKey;
    if (!roleKey) return NextResponse.json({ error: "roleKey is required" }, { status: 400 });

    const { error } = await supabase.rpc("admin_audited_toggle", {
      p_table: "role_assistants",
      p_col_a: "role_key",
      p_val_a: roleKey,
      p_col_b: "assistant_key",
      p_val_b: assistantKey,
      p_actor_type: "employee",
      p_actor_id: actorId,
      p_entity_table: "role_assistants",
      p_entity_id: `${roleKey}:${assistantKey}`,
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ ok: true });
  }

  // ---- Actions on the assistant itself (no chatId) ------------------------

  if (action === "save_prompt" || action === "save_introduction") {
    const { data: before } = await supabase
      .from("assistants")
      .select("system_prompt, introduction")
      .eq("key", assistantKey)
      .maybeSingle();

    // Empty or whitespace-only is stored as NULL, not as "". Both fall back to
    // the built-in when read (see lib/brain/assistant-config.ts), but only NULL
    // says so in the console — "" would display as an override that is somehow
    // also the built-in, which is a state nobody can reason about.
    const normalise = (v: string | null | undefined) => (v && v.trim() ? v : null);
    const field = action === "save_prompt" ? "system_prompt" : "introduction";
    const value = action === "save_prompt" ? normalise(body.systemPrompt) : normalise(body.introduction);

    // Write + version snapshot + repoint live_prompt_version_id + audit, one
    // transaction (0076) — see admin_assistants_save_text's own header for why
    // this save path is the one place a lost audit row would also be a lost
    // version of the wording.
    const { data: rpcResult, error } = await supabase.rpc("admin_assistants_save_text", {
      p_assistant_key: assistantKey,
      p_field: field,
      p_value: value,
      p_prev_system: before?.system_prompt ?? null,
      p_prev_intro: before?.introduction ?? null,
      p_note: action === "save_prompt" ? "system prompt" : "introduction",
      p_actor_type: "employee",
      p_actor_id: actorId,
      p_actor_employee: session.identity.employee?.id ?? null,
      p_before: before ?? null,
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ ok: true, versionId: rpcResult?.version_id ?? null });
  }

  // ---- Testing a prompt version -------------------------------------------
  //
  // The gap migration 0036's own header named and did not close: "A prompt
  // regression is invisible in a way a code regression is not. Nothing throws.
  // The answers just get worse." The nine v1 questions are the detector; these
  // three actions are how the console runs them.
  //
  // ONE QUESTION PER REQUEST. A question is a real tool loop against Moonshot —
  // 40-70 seconds — so nine of them is nine minutes, well past any serverless
  // ceiling. The browser loops and shows progress instead, which also means the
  // person editing watches each answer arrive rather than staring at a spinner.
  if (action === "eval_question") {
    const versionId = body.versionId ?? "";
    const questionId = Number(body.questionId);
    if (!versionId) return NextResponse.json({ error: "versionId is required" }, { status: 400 });

    // The REAL fixture dates, the same ones the CLI suite reads. Called with no
    // argument this used the computed intervals, which drift from the seeded
    // rows a day at a time — so the console and the CLI could return different
    // verdicts for the identical prompt, and there would be no way to tell
    // which was lying.
    const fixtureDates = await readFixtureDates(supabase);
    const question = buildEvalQuestions(fixtureDates).find((q) => q.id === questionId);
    if (!question) return NextResponse.json({ error: `No question ${questionId}` }, { status: 400 });

    const version = await getPromptVersion(supabase, assistantKey, versionId);
    if (!version) {
      return NextResponse.json({ error: `No prompt version ${versionId}` }, { status: 404 });
    }

    // Re-asserted every question rather than once at the start. A full-history
    // Freshdesk sync can overwrite these two fixture rows via upsert on
    // freshdesk_ticket_id, which breaks question 6 in a way that reads exactly
    // like a prompt regression. Two upserted rows cost ~30ms against a 40s
    // model call, so there is nothing to save by being clever about it.
    await supabase.from("tickets").upsert(fixtureTickets(), { onConflict: "freshdesk_ticket_id" });

    const startedAt = Date.now();
    let answer = "";
    let error: string | null = null;
    try {
      // Calls the reasoner directly rather than looping back through
      // /api/brain/ask. What is under test is the PROMPT, and the route's other
      // layers — identity, rate limits, conversation logging — cannot be
      // affected by it. Tools and capabilities are left unfiltered so the
      // result measures the prompt and not the administrator's own role.
      //
      // TIER IS PINNED. Letting the router pick would mean version A scored on
      // the cheap model and version B on the strong one, and the comparison
      // between them — the entire point — would be meaningless.
      // 15.3.1: this call site is the argument for the options object. It used
      // to read `undefined, version.systemPrompt, undefined, "medium"` — two
      // placeholders existing only to reach the argument after them, and an
      // unlabelled "medium" whose meaning depended on counting commas.
      // 16.F.10: the "unfiltered" above is now WRITTEN DOWN rather than
      // expressed by omission. This call used to pass no `allowedTools` and no
      // `capabilities` at all, and both fields defaulted to undefined, which
      // `tools.ts` reads as SHOW EVERYTHING. That was deliberate and correct
      // here — and completely indistinguishable from a call site that had
      // simply forgotten one. `security` is a required field now, so the
      // choice has to be made, and `unrestrictedSecurityContext` records why.
      const result = await answerQuestion({
        supabase,
        question: question.question,
        clientIdHint: EVAL_CLIENT_ID,
        systemPrompt: version.systemPrompt,
        security: unrestrictedSecurityContext(
          "prompt eval measures the PROMPT, not the administrator's own role",
          "admin/prompt-eval"
        ),
        tier: "medium",
      });
      answer = result.answer;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }

    const passed = !error && question.check(answer);
    return NextResponse.json({
      id: question.id,
      question: question.question,
      why: question.why,
      passed,
      answer,
      error,
      latencyMs: Date.now() - startedAt,
    });
  }

  if (action === "eval_record") {
    const versionId = body.versionId ?? "";
    const results = Array.isArray(body.results) ? body.results : null;
    if (!versionId || !results) {
      return NextResponse.json({ error: "versionId and results are required" }, { status: 400 });
    }
    const score = results.filter((r) => r?.passed).length;

    // 0103: record WHICH prompt this verdict is about, resolved through the
    // same function the run itself used so the two cannot disagree. Without
    // this the column stays null forever and every fresh verdict reads stale —
    // a check that fires on everything is the same as one that fires on nothing.
    const version = await getPromptVersion(supabase, assistantKey, versionId);
    if (!version) {
      return NextResponse.json({ error: `No prompt version ${versionId}` }, { status: 404 });
    }

    const { error } = await supabase.rpc("admin_audited_write", {
      p_action: "update",
      p_table: "assistant_prompt_versions",
      p_where: { id: versionId, assistant_key: assistantKey },
      p_set: {
        eval_status: score === results.length ? "passed" : "failed",
        eval_score: score,
        eval_total: results.length,
        eval_ran_at: new Date().toISOString(),
        eval_prompt_digest: version.digest,
        // Answers kept, truncated. A failing check on a factually correct
        // answer means the CHECK is wrong — that has happened three times in
        // this suite's history — and without the answer there is no way to tell
        // a bad prompt from a bad assertion.
        eval_detail: results.map((r) => ({ ...r, answer: String(r?.answer ?? "").slice(0, 4000) })),
      },
      p_actor_type: "employee",
      p_actor_id: actorId,
      p_entity_table: "assistant_prompt_versions",
      p_entity_id: versionId,
      p_audit_action: "update",
      p_after: { eval_score: score, eval_total: results.length },
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ ok: true, score, total: results.length });
  }

  // Put an older version's text back live.
  //
  // Repoints `live_prompt_version_id` at the EXISTING row rather than writing a
  // new one. The old row already carries the eval verdict for exactly this
  // text; copying it into a fresh "untested" version would make a known-good
  // prompt look unproven at the moment somebody is reaching for it because
  // everything else went wrong.
  if (action === "revert_prompt") {
    const versionId = body.versionId ?? "";
    if (!versionId) return NextResponse.json({ error: "versionId is required" }, { status: 400 });

    const { data: target } = await supabase
      .from("assistant_prompt_versions")
      .select("id, system_prompt, introduction")
      .eq("id", versionId)
      .eq("assistant_key", assistantKey)
      .maybeSingle();
    if (!target) return NextResponse.json({ error: `No prompt version ${versionId}` }, { status: 404 });

    const { data: before } = await supabase
      .from("assistants")
      .select("system_prompt, introduction, live_prompt_version_id")
      .eq("key", assistantKey)
      .maybeSingle();

    const { error } = await supabase.rpc("admin_audited_write", {
      p_action: "update",
      p_table: "assistants",
      p_where: { key: assistantKey },
      p_set: {
        system_prompt: target.system_prompt,
        introduction: target.introduction,
        live_prompt_version_id: target.id,
      },
      p_actor_type: "employee",
      p_actor_id: actorId,
      p_entity_table: "assistants",
      p_entity_id: assistantKey,
      p_audit_action: "update",
      p_before: before,
      p_after: { system_prompt: target.system_prompt, live_prompt_version_id: target.id, note: "reverted" },
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ ok: true });
  }

  if (action === "toggle_tool") {
    if (!body.toolName) {
      return NextResponse.json({ error: "toolName is required" }, { status: 400 });
    }
    const { data: tool } = await supabase
      .from("assistant_tools")
      .select("enabled")
      .eq("assistant_key", assistantKey)
      .eq("tool_name", body.toolName)
      .maybeSingle();

    if (!tool) return NextResponse.json({ error: "No such tool on this assistant" }, { status: 404 });

    const { error } = await supabase.rpc("admin_audited_write", {
      p_action: "update",
      p_table: "assistant_tools",
      p_where: { assistant_key: assistantKey, tool_name: body.toolName },
      p_set: { enabled: !tool.enabled },
      p_actor_type: "employee",
      p_actor_id: actorId,
      p_entity_table: "assistant_tools",
      p_entity_id: `${assistantKey}:${body.toolName}`,
      p_audit_action: "update",
      p_before: { enabled: tool.enabled },
      p_after: { enabled: !tool.enabled },
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ ok: true });
  }

  /**
   * ---- 2.4.2.3 — re-map a tool to a different permission ----
   *
   * The tools table has always shown WHICH permission gates each tool and
   * never been able to change it, so moving `client_360` from `client.read`
   * to `client.money` was a migration. That is the same shape as escalation
   * routes (0180): a table designed to be data, editable only by an engineer.
   *
   * THE PERMISSION MUST EXIST, and it is checked here rather than left to the
   * FK. `assistant_tools.permission_key` references `permissions(key) on
   * delete restrict`, so a bad value is refused either way — but the FK error
   * says "violates foreign key constraint" and this says which permission was
   * not found, on a screen where the value came from a dropdown and a failure
   * therefore means something stranger than a typo.
   */
  if (action === "remap_tool_permission") {
    if (!body.toolName || !body.permissionKey) {
      return NextResponse.json({ error: "toolName and permissionKey are required" }, { status: 400 });
    }

    const [{ data: tool }, { data: permission }] = await Promise.all([
      supabase
        .from("assistant_tools")
        .select("permission_key")
        .eq("assistant_key", assistantKey)
        .eq("tool_name", body.toolName)
        .maybeSingle(),
      supabase.from("permissions").select("key").eq("key", body.permissionKey).maybeSingle(),
    ]);

    if (!tool) return NextResponse.json({ error: "No such tool on this assistant" }, { status: 404 });
    if (!permission) {
      return NextResponse.json({ error: `No permission named "${body.permissionKey}"` }, { status: 400 });
    }
    if (tool.permission_key === body.permissionKey) {
      // Not an error and not a write. An audit row saying a value changed to
      // itself is noise in the one log that has to stay readable.
      return NextResponse.json({ ok: true, unchanged: true });
    }

    const { error } = await supabase.rpc("admin_audited_write", {
      p_action: "update",
      p_table: "assistant_tools",
      // BOTH halves of the composite key. Sending only `tool_name` would remap
      // that tool on every assistant that has it.
      p_where: { assistant_key: assistantKey, tool_name: body.toolName },
      p_set: { permission_key: body.permissionKey },
      p_actor_type: "employee",
      p_actor_id: actorId,
      p_entity_table: "assistant_tools",
      p_entity_id: `${assistantKey}:${body.toolName}`,
      p_audit_action: "update",
      p_before: { permission_key: tool.permission_key },
      p_after: { permission_key: body.permissionKey },
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ ok: true });
  }

  /**
   * ---- 2.4.5.4 — link or unlink a data source ----
   *
   * `assistant_sources` is a join table with nothing but its composite key, so
   * linking is an INSERT and unlinking is a DELETE; there is no soft-delete
   * column and adding one would be inventing state the table does not have.
   *
   * UNLINKING LOSES NOTHING, which is what makes a hard delete right here. The
   * connection keeps its rows, its run history and its credentials; what goes
   * is one assistant's permission to read it. Re-linking is the same button.
   *
   * IT REFUSES THE LAST SOURCE. An assistant with no sources still answers —
   * it just answers from nothing, and the failure looks like the model having
   * gone stupid rather than like a checkbox. `client_360` returning empty for
   * every client is indistinguishable from a broken database from the chat.
   */
  if (action === "link_source" || action === "unlink_source") {
    if (!body.connectionKey) {
      return NextResponse.json({ error: "connectionKey is required" }, { status: 400 });
    }

    const [{ data: connection }, { data: existing }] = await Promise.all([
      supabase.from("connections").select("key, name").eq("key", body.connectionKey).maybeSingle(),
      supabase
        .from("assistant_sources")
        .select("connection_key")
        .eq("assistant_key", assistantKey),
    ]);

    if (!connection) {
      return NextResponse.json({ error: `No connection named "${body.connectionKey}"` }, { status: 404 });
    }
    const linked = new Set((existing ?? []).map((r) => r.connection_key));

    if (action === "link_source") {
      if (linked.has(body.connectionKey)) return NextResponse.json({ ok: true, unchanged: true });
      const { error } = await supabase.rpc("admin_audited_write", {
        p_action: "insert",
        p_table: "assistant_sources",
        p_where: null,
        p_set: { assistant_key: assistantKey, connection_key: body.connectionKey },
        p_actor_type: "employee",
        p_actor_id: actorId,
        p_entity_table: "assistant_sources",
        p_entity_id: `${assistantKey}:${body.connectionKey}`,
        p_audit_action: "insert",
        p_before: null,
        p_after: { assistant_key: assistantKey, connection_key: body.connectionKey },
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ ok: true });
    }

    if (!linked.has(body.connectionKey)) return NextResponse.json({ ok: true, unchanged: true });
    if (linked.size <= 1) {
      return NextResponse.json(
        {
          error:
            "That is the only source this agent has. Removing it leaves it answering from nothing, which reads like a broken model rather than a setting — link another source first.",
        },
        { status: 400 }
      );
    }

    const { error } = await supabase.rpc("admin_audited_write", {
      p_action: "delete",
      p_table: "assistant_sources",
      // Both halves. Half a composite key here would unlink this connection
      // from every assistant, and `admin_audited_write` only refuses an EMPTY
      // where — it cannot know that one column of two is not enough.
      p_where: { assistant_key: assistantKey, connection_key: body.connectionKey },
      p_set: null,
      p_actor_type: "employee",
      p_actor_id: actorId,
      p_entity_table: "assistant_sources",
      p_entity_id: `${assistantKey}:${body.connectionKey}`,
      p_audit_action: "delete",
      p_before: { assistant_key: assistantKey, connection_key: body.connectionKey },
      p_after: null,
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ ok: true });
  }

  // ---- 16.F.18 — the model/routing settings model-policy.ts already reads
  // live, exposed for the first time. See migration 0144 (tiers) and 0110
  // (reasoner_key) for what each column means and why null means "inherit
  // the platform default" for all four.
  if (action === "save_agent_settings") {
    const TIER_VALUES = new Set(["cheap", "medium", "strong"]);
    const normaliseTier = (v: unknown): string | null | undefined => {
      if (v === null || v === undefined || v === "") return null;
      return typeof v === "string" && TIER_VALUES.has(v) ? v : undefined;
    };
    const preferredTier = normaliseTier(body.preferredTier);
    const fallbackTier = normaliseTier(body.fallbackTier);
    const taskCeilingTier = normaliseTier(body.taskCeilingTier);
    if (preferredTier === undefined || fallbackTier === undefined || taskCeilingTier === undefined) {
      return NextResponse.json({ error: `Tier must be one of ${[...TIER_VALUES].join(", ")}, or empty.` }, { status: 400 });
    }

    // The live registry, not a hardcoded ['direct','dify'] — 0110's own
    // migration deliberately left this column with no DB CHECK because the
    // valid set lives in code, and a second, hand-typed copy here would be
    // exactly the "third copy that drifts" that migration warned against.
    const reasonerKey =
      body.reasonerKey === null || body.reasonerKey === undefined || body.reasonerKey === ""
        ? null
        : registeredReasonerKeys().includes(body.reasonerKey)
          ? body.reasonerKey
          : undefined;
    if (reasonerKey === undefined) {
      return NextResponse.json(
        { error: `reasonerKey must be one of ${registeredReasonerKeys().join(", ")}, or empty.` },
        { status: 400 }
      );
    }

    const { data: before } = await supabase
      .from("assistants")
      .select("preferred_tier, fallback_tier, task_ceiling_tier, reasoner_key")
      .eq("key", assistantKey)
      .maybeSingle();

    const { error } = await supabase.rpc("admin_audited_write", {
      p_action: "update",
      p_table: "assistants",
      p_where: { key: assistantKey },
      p_set: {
        preferred_tier: preferredTier,
        fallback_tier: fallbackTier,
        task_ceiling_tier: taskCeilingTier,
        reasoner_key: reasonerKey,
      },
      p_actor_type: "employee",
      p_actor_id: actorId,
      p_entity_table: "assistants",
      p_entity_id: assistantKey,
      p_audit_action: "update",
      p_before: before,
      p_after: { preferred_tier: preferredTier, fallback_tier: fallbackTier, task_ceiling_tier: taskCeilingTier, reasoner_key: reasonerKey },
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ ok: true });
  }

  // ---- Everything below is a group-chat action and needs a chatId ---------

  if (!chatId) {
    return NextResponse.json({ error: "chatId is required for this action" }, { status: 400 });
  }

  const { data: before } = await supabase
    .from("assistant_chats")
    .select("status, name, note")
    .eq("assistant_key", assistantKey)
    .eq("chat_id", chatId)
    .maybeSingle();

  switch (action) {
    /**
     * ── 2.4.3.2 — pause or resume a door ─────────────────────────────────
     *
     * The reverse of this console's usual defect. `channels.status` used to be
     * a control the console offered and nothing read — §16.0.5 fixed that end,
     * so `resolveChannel` now refuses a paused door with `channel_paused` and
     * the whole ask path honours it. What was missing was any way to SET it:
     * enforcement with no switch, rather than a switch with no enforcement.
     *
     * WHY IT IS WORTH HAVING. Pausing `mira-lark` stops MIRA answering in Lark
     * within seconds and without a deploy — the control you want during an
     * incident, when the alternative is a code change and a build.
     *
     * NO GUARD AGAINST PAUSING EVERYTHING, DELIBERATELY. The models page
     * refuses a change that would leave a complexity tier unreachable, because
     * that state is always a mistake. This is not: "stop answering everywhere,
     * now" is a legitimate and occasionally urgent instruction, and a console
     * that refused it would send somebody to the database at the worst moment.
     * The UI names the consequence instead, which is the right place for it.
     */
    case "toggle_channel": {
      const channelKey = body.channelKey;
      if (!channelKey) return NextResponse.json({ error: "channelKey is required" }, { status: 400 });

      const { data: channel } = await supabase
        .from("channels")
        .select("key, name, status, assistant_key")
        .eq("key", channelKey)
        .maybeSingle();
      if (!channel) return NextResponse.json({ error: `No channel "${channelKey}"` }, { status: 404 });

      // The channel must belong to the assistant whose page asked. Without
      // this the route would take any channel key from any assistant's screen,
      // which is a cross-tenant write in a system that is one tenant today and
      // may not always be.
      if (channel.assistant_key !== assistantKey) {
        return NextResponse.json(
          { error: `Channel "${channelKey}" does not belong to ${assistantKey}` },
          { status: 400 }
        );
      }

      const next = channel.status === "active" ? "paused" : "active";
      const { error } = await supabase.rpc("admin_audited_write", {
        p_action: "update",
        p_table: "channels",
        p_where: { key: channelKey },
        // NO `updated_at` HERE. `trg_set_updated_at` fires BEFORE UPDATE on
        // this table and sets it, and the column is deliberately not in
        // `admin_writable_fields` — passing it made the RPC refuse the whole
        // write. CLAUDE.md already records what that column means here:
        // "when WE last wrote this row", owned by the trigger, not by callers.
        p_set: { status: next },
        p_actor_type: "employee",
        p_actor_id: actorId,
        p_entity_table: "channels",
        p_entity_id: channelKey,
        p_audit_action: "update",
        p_before: { status: channel.status },
        p_after: { status: next },
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ ok: true, status: next });
    }

    /**
     * ── 2.4.1.1 — edit name, description and status ──────────────────────
     *
     * The three fields a person changes about an agent that are not about
     * what it says or which model answers: what it is called, what it is for,
     * and whether it is answering at all.
     *
     * `key` IS NOT EDITABLE and 0191 asserts it can never become so. 0154 made
     * the argument for `models` and it holds identically: a row's own identity
     * cannot be SETtable through a path that matches on `p_where` and applies
     * `p_set`, or one row could be renamed onto another's identity and every
     * foreign key pointing at the old value would follow or break.
     *
     * ── RETIRING THE LAST ACTIVE AGENT IS REFUSED. PAUSING IT IS NOT ──────
     *
     * A deliberate asymmetry, and the reasoning is the same one that decided
     * the channel toggle should NOT guard against pausing every door.
     *
     * "Pause everything, now" is an emergency instruction with a real use, and
     * a console that refused it would send somebody to the database at the
     * worst moment. **"Retire the last agent" has no emergency reading.**
     * Retirement is decommissioning — the seven specialists were retired in
     * 16.F.27 and stayed that way — so doing it to the only remaining agent
     * leaves the system with nothing behind any door and no obvious way back
     * for whoever finds it.
     *
     * So pause is always allowed, retire is refused when it would empty the
     * roster, and the message names what to do instead.
     */
    case "save_identity": {
      const name = (body.name ?? "").trim();
      const description = (body.description ?? "").trim();
      const status = body.status;

      if (!name) return NextResponse.json({ error: "A name is required." }, { status: 400 });
      if (status && !["active", "paused", "retired"].includes(status)) {
        return NextResponse.json({ error: `Unknown status "${status}"` }, { status: 400 });
      }

      const { data: before } = await supabase
        .from("assistants")
        .select("name, description, status")
        .eq("key", assistantKey)
        .maybeSingle();
      if (!before) return NextResponse.json({ error: `No assistant "${assistantKey}"` }, { status: 404 });

      if (status === "retired" && before.status !== "retired") {
        const { count } = await supabase
          .from("assistants")
          .select("key", { count: "exact", head: true })
          .eq("status", "active")
          .neq("key", assistantKey);
        if (!count) {
          return NextResponse.json(
            {
              error:
                `Retiring ${before.name} would leave no active agent, and every door would refuse ` +
                `every question with nothing on screen to say why. If you mean to stop it answering ` +
                `for now, set it to Paused instead — that is reversible and says so.`,
            },
            { status: 409 }
          );
        }
      }

      // No `updated_at`: `trg_set_updated_at` owns it, and passing it makes
      // the RPC refuse the whole write — the mistake 16.F.60 records.
      const set: Record<string, unknown> = { name, description: description || null };
      if (status) set.status = status;

      const { error } = await supabase.rpc("admin_audited_write", {
        p_action: "update",
        p_table: "assistants",
        p_where: { key: assistantKey },
        p_set: set,
        p_actor_type: "employee",
        p_actor_id: actorId,
        p_entity_table: "assistants",
        p_entity_id: assistantKey,
        p_audit_action: "update",
        p_before: before,
        p_after: set,
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ ok: true });
    }

    case "approve_chat":
    case "block_chat": {
      const status = action === "approve_chat" ? "approved" : "blocked";
      const { error } = await supabase.rpc("admin_audited_write", {
        p_action: "update",
        p_table: "assistant_chats",
        p_where: { assistant_key: assistantKey, chat_id: chatId },
        p_set: {
          status,
          decided_by: session.identity.employee?.id ?? null,
          decided_at: new Date().toISOString(),
          // Clear the refusal note — it describes a decision that has now been
          // overruled, and leaving it would make the row contradict itself.
          note: status === "approved" ? null : before?.note ?? null,
        },
        p_actor_type: "employee",
        p_actor_id: actorId,
        p_entity_table: "assistant_chats",
        p_entity_id: `${assistantKey}:${chatId}`,
        p_audit_action: "update",
        p_before: before,
        p_after: { status },
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ ok: true });
    }

    case "forget_chat": {
      // Deleting is not the same as blocking, and both are useful: blocked
      // keeps the record of a refused group, forgotten drops a chat that no
      // longer exists. Either way the answering path refuses it, because it
      // requires status = 'approved' rather than the absence of a block.
      const { error } = await supabase.rpc("admin_audited_write", {
        p_action: "delete",
        p_table: "assistant_chats",
        p_where: { assistant_key: assistantKey, chat_id: chatId },
        p_set: {},
        p_actor_type: "employee",
        p_actor_id: actorId,
        p_entity_table: "assistant_chats",
        p_entity_id: `${assistantKey}:${chatId}`,
        p_audit_action: "delete",
        p_before: before,
      });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ ok: true });
    }

    default:
      return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
  }
}
