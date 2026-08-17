import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi } from "@/lib/admin/guard";
import { writeAuditLog } from "@/lib/audit";
import { answerQuestion } from "@/lib/brain/reasoner";
import { getPromptVersion } from "@/lib/brain/assistant-config";
import { buildEvalQuestions, fixtureTickets, readFixtureDates, EVAL_CLIENT_ID } from "@/lib/brain/eval-suite";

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
    systemPrompt?: string | null;
    introduction?: string | null;
    toolName?: string;
    name?: string;
    description?: string;
    copyToolsFrom?: string | null;
    roleKeys?: string[];
    roleKey?: string;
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

    const { error: insErr } = await supabase.from("assistants").insert({
      key: assistantKey,
      name,
      description: body.description || null,
      status: "active",
    });
    if (insErr) {
      if (insErr.code === "23505") {
        return NextResponse.json({ error: `An assistant with key "${assistantKey}" already exists.` }, { status: 409 });
      }
      return NextResponse.json({ error: insErr.message }, { status: 400 });
    }

    // A web channel by default. An assistant with no channel cannot be reached
    // at all, which looks identical to one that is broken; Lark needs its own
    // bot registered in the Lark console, so that channel is not something this
    // endpoint can honestly create.
    await supabase.from("channels").insert({
      key: `${assistantKey}-web`,
      assistant_key: assistantKey,
      kind: "web",
      name: `${name}-Web`,
      status: "active",
    });

    // Tools are copied only if asked. A new assistant that silently inherits
    // reach into client contracts is a security decision made by a default.
    if (body.copyToolsFrom) {
      const { data: source } = await supabase
        .from("assistant_tools")
        .select("tool_name, permission_key, enabled")
        .eq("assistant_key", body.copyToolsFrom);
      if (source?.length) {
        await supabase
          .from("assistant_tools")
          .insert(source.map((t) => ({ ...t, assistant_key: assistantKey })));
      }
    }

    for (const roleKey of body.roleKeys ?? []) {
      await supabase.from("role_assistants").insert({ role_key: roleKey, assistant_key: assistantKey });
    }

    await writeAuditLog({
      actorType: "employee",
      actorId,
      entityTable: "assistants",
      entityId: assistantKey,
      action: "create",
      after: {
        name,
        copied_tools_from: body.copyToolsFrom ?? null,
        roles: body.roleKeys ?? [],
      },
    });
    return NextResponse.json({ ok: true, key: assistantKey });
  }

  if (action === "toggle_role") {
    const roleKey = body.roleKey;
    if (!roleKey) return NextResponse.json({ error: "roleKey is required" }, { status: 400 });

    const { data: existing } = await supabase
      .from("role_assistants")
      .select("role_key")
      .eq("role_key", roleKey)
      .eq("assistant_key", assistantKey)
      .maybeSingle();

    if (existing) {
      const { error } = await supabase
        .from("role_assistants")
        .delete()
        .eq("role_key", roleKey)
        .eq("assistant_key", assistantKey);
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      await writeAuditLog({
        actorType: "employee", actorId, entityTable: "role_assistants",
        entityId: `${roleKey}:${assistantKey}`, action: "delete",
      });
    } else {
      const { error } = await supabase
        .from("role_assistants")
        .insert({ role_key: roleKey, assistant_key: assistantKey });
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      await writeAuditLog({
        actorType: "employee", actorId, entityTable: "role_assistants",
        entityId: `${roleKey}:${assistantKey}`, action: "create",
      });
    }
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
    const patch =
      action === "save_prompt"
        ? { system_prompt: normalise(body.systemPrompt) }
        : { introduction: normalise(body.introduction) };

    const { error } = await supabase.from("assistants").update(patch).eq("key", assistantKey);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });

    // Snapshot BOTH fields, not just the edited one, so a version is a complete
    // record of how the assistant spoke rather than a diff that only means
    // something when replayed in order.
    const { data: version } = await supabase
      .from("assistant_prompt_versions")
      .insert({
        assistant_key: assistantKey,
        system_prompt: action === "save_prompt" ? normalise(body.systemPrompt) : before?.system_prompt ?? null,
        introduction:
          action === "save_introduction" ? normalise(body.introduction) : before?.introduction ?? null,
        changed_by: session.identity.employee?.id ?? null,
        note: action === "save_prompt" ? "system prompt" : "introduction",
      })
      .select("id")
      .single();

    // Point the assistant at the version its live text now comes from. Without
    // this the console has to guess that "live" means "newest", which is true
    // until the first revert and quietly wrong afterwards — see migration 0050.
    if (version?.id) {
      await supabase
        .from("assistants")
        .update({ live_prompt_version_id: version.id })
        .eq("key", assistantKey);
    }

    await writeAuditLog({
      actorType: "employee",
      actorId,
      entityTable: "assistants",
      entityId: assistantKey,
      action: "update",
      before,
      after: patch,
    });
    return NextResponse.json({ ok: true, versionId: version?.id ?? null });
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
      const result = await answerQuestion(
        supabase,
        question.question,
        EVAL_CLIENT_ID,
        undefined,
        version.systemPrompt,
        undefined,
        "medium"
      );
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
    const { error } = await supabase
      .from("assistant_prompt_versions")
      .update({
        eval_status: score === results.length ? "passed" : "failed",
        eval_score: score,
        eval_total: results.length,
        eval_ran_at: new Date().toISOString(),
        // Answers kept, truncated. A failing check on a factually correct
        // answer means the CHECK is wrong — that has happened three times in
        // this suite's history — and without the answer there is no way to tell
        // a bad prompt from a bad assertion.
        eval_detail: results.map((r) => ({ ...r, answer: String(r?.answer ?? "").slice(0, 4000) })),
      })
      .eq("id", versionId)
      .eq("assistant_key", assistantKey);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });

    await writeAuditLog({
      actorType: "employee", actorId, entityTable: "assistant_prompt_versions",
      entityId: versionId, action: "update",
      after: { eval_score: score, eval_total: results.length },
    });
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

    const { error } = await supabase
      .from("assistants")
      .update({
        system_prompt: target.system_prompt,
        introduction: target.introduction,
        live_prompt_version_id: target.id,
      })
      .eq("key", assistantKey);
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });

    await writeAuditLog({
      actorType: "employee", actorId, entityTable: "assistants",
      entityId: assistantKey, action: "update", before,
      after: { system_prompt: target.system_prompt, live_prompt_version_id: target.id, note: "reverted" },
    });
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

    const { error } = await supabase
      .from("assistant_tools")
      .update({ enabled: !tool.enabled })
      .eq("assistant_key", assistantKey)
      .eq("tool_name", body.toolName);

    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    await writeAuditLog({
      actorType: "employee",
      actorId,
      entityTable: "assistant_tools",
      entityId: `${assistantKey}:${body.toolName}`,
      action: "update",
      before: { enabled: tool.enabled },
      after: { enabled: !tool.enabled },
    });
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

  const audit = (act: "update" | "delete", after?: unknown) =>
    writeAuditLog({
      actorType: "employee",
      actorId,
      entityTable: "assistant_chats",
      entityId: `${assistantKey}:${chatId}`,
      action: act,
      before,
      after,
    });

  switch (action) {
    case "approve_chat":
    case "block_chat": {
      const status = action === "approve_chat" ? "approved" : "blocked";
      const { error } = await supabase
        .from("assistant_chats")
        .update({
          status,
          decided_by: session.identity.employee?.id ?? null,
          decided_at: new Date().toISOString(),
          // Clear the refusal note — it describes a decision that has now been
          // overruled, and leaving it would make the row contradict itself.
          note: status === "approved" ? null : before?.note ?? null,
        })
        .eq("assistant_key", assistantKey)
        .eq("chat_id", chatId);

      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      await audit("update", { status });
      return NextResponse.json({ ok: true });
    }

    case "forget_chat": {
      // Deleting is not the same as blocking, and both are useful: blocked
      // keeps the record of a refused group, forgotten drops a chat that no
      // longer exists. Either way the answering path refuses it, because it
      // requires status = 'approved' rather than the absence of a block.
      const { error } = await supabase
        .from("assistant_chats")
        .delete()
        .eq("assistant_key", assistantKey)
        .eq("chat_id", chatId);

      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      await audit("delete");
      return NextResponse.json({ ok: true });
    }

    default:
      return NextResponse.json({ error: `Unknown action: ${action}` }, { status: 400 });
  }
}
