import { NextRequest, NextResponse } from "next/server";
import { supabaseService } from "@/lib/supabase";
import { requireAdminApi } from "@/lib/admin/guard";

import { invalidateTierModels } from "@/lib/brain/llm/registry";

export const dynamic = "force-dynamic";

/**
 * POST /api/admin/models — providers, models and tier routing.
 *
 * Every mutation here changes which model answers a real question, so all of
 * them are audited and all of them drop the registry cache so the change is
 * live within the request rather than up to a minute later.
 *
 * NOTHING HERE ACCEPTS AN API KEY, deliberately. The database stores the NAME
 * of an env var, never its value (0038). An endpoint that could write a
 * credential is an endpoint that puts one into `backups/`, and a screen that
 * could read one back is one that will eventually show it to the wrong person.
 * Keys are set in Vercel.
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
    providerKey?: string;
    modelKey?: string;
    modelId?: string;
    name?: string;
    tier?: string | null;
    field?: string;
    value?: string | null;
    inCost?: string;
    assistantKey?: string;
    // The position within a complexity chain, sent only by add_model. Named
    // `order` rather than `value` because add_model already carries two
    // other scalars and a third called `value` would be unreadable at the
    // call site.
    order?: string | number | null;
    outCost?: string;
  };

  const supabase = supabaseService();
  const actorId = session.identity.employee?.id ?? session.email ?? "unknown-admin";
  // Every branch below writes and audits as one Postgres transaction (0076)
  // via admin_audited_write, rather than a bare UPDATE/INSERT followed by a
  // separate writeAuditLog() call — a crash between the two used to mean a
  // model or provider changed with no record of who did it.
  const audited = (
    table: string,
    where: Record<string, unknown>,
    set: Record<string, unknown>,
    entityId: string,
    auditAction: "create" | "update" | "delete",
    after?: unknown,
    before?: unknown,
    /**
     * 16.F.49. The WRITE the database performs, which is not always the same
     * as what the audit calls it. Defaulted to "update" so every existing
     * caller is untouched; a delete has to say so, because the RPC needs to
     * know whether to look for a row to change or a row to remove.
     */
    writeAction: "insert" | "update" | "delete" = "update"
  ) =>
    supabase.rpc("admin_audited_write", {
      p_action: writeAction,
      p_table: table,
      p_where: where,
      p_set: set,
      p_actor_type: "employee",
      p_actor_id: actorId,
      p_entity_table: table,
      p_entity_id: entityId,
      p_audit_action: auditAction,
      p_before: before ?? null,
      p_after: after ?? null,
    });

  /**
   * ── 16.F.38 — NEVER LEAVE A TIER WITH NOTHING TO ANSWER IT ───────────────
   *
   * Rupash, 2026-08-31: *"when enable or disable, we need to ensure we can't
   * disable the default Provider and Model and if we need to disable the
   * default provider and models then we need to first assign other provider
   * and model as default and then only can deactivate that one."*
   *
   * WHAT IS IMPLEMENTED IS THE PRINCIPLE HE IS PROTECTING, NOT THE LITERAL
   * RULE, and the difference is worth stating because it is a deviation.
   * There is no `is_default` column: the default is DERIVED — the lowest
   * `fallback_order` among models that are active AND whose provider is
   * active. So with two healthy models in a tier, disabling the first simply
   * promotes the second, which is the whole point of a failover chain.
   * Forbidding that would force a pointless two-step on the safe case while
   * doing nothing about the dangerous one.
   *
   * The dangerous one is a tier left with NO reachable model. That is what
   * this refuses, in both directions — a model switched off, or the provider
   * underneath it switched off.
   *
   * IT IS NOT TRUE THAT NOTHING WOULD ANSWER. `TIER_MODELS` in each adapter
   * is a floor and would silently take over — which is exactly the hardcoding
   * he objected to two messages ago: the console would show a tier with
   * nothing in it while a value compiled into the code quietly served every
   * question. **A silent fallback to something invisible is worse than a
   * refusal**, so this refuses and says which tier.
   */
  async function reachableByTier(): Promise<Map<string, string[]>> {
    const [{ data: models }, { data: providers }] = await Promise.all([
      supabase.from("models").select("key, tier, status, provider_key, fallback_order"),
      supabase.from("model_providers").select("key, status"),
    ]);
    const activeProviders = new Set(
      (providers ?? []).filter((p) => p.status === "active").map((p) => p.key as string)
    );
    const byTier = new Map<string, string[]>();
    for (const m of models ?? []) {
      if (m.status !== "active") continue;
      if (!activeProviders.has(m.provider_key as string)) continue;
      const t = String(m.tier ?? "");
      if (!t) continue;
      byTier.set(t, [...(byTier.get(t) ?? []), m.key as string]);
    }
    return byTier;
  }

  /** Which tiers would be emptied by removing `keys` from the reachable set. */
  const tiersEmptiedBy = (byTier: Map<string, string[]>, keys: Set<string>) =>
    [...byTier.entries()]
      .filter(([, ks]) => ks.length > 0 && ks.every((k) => keys.has(k)))
      .map(([t]) => t);

  const num = (v: string | null | undefined) => {
    if (v == null || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : undefined; // undefined = invalid
  };

  switch (body.action) {
    case "toggle_provider": {
      if (!body.providerKey) return NextResponse.json({ error: "providerKey is required" }, { status: 400 });
      const { data: p } = await supabase
        .from("model_providers")
        .select("status, api_key_env")
        .eq("key", body.providerKey)
        .maybeSingle();
      if (!p) return NextResponse.json({ error: "No such provider" }, { status: 404 });

      const next = p.status === "active" ? "inactive" : "active";

      // ── 16.F.35 — A PROVIDER WITH NO KEY MAY NOT BE SWITCHED ON ──────────
      //
      // Rupash, 2026-08-31: *"It still says key missing in Backend even though
      // it shows ACTIVE in the backend. how can this be active when the KEY is
      // missing?"* — the screen was telling him both things at once and
      // neither was wrong.
      //
      // It let him. The page ALREADY computes and displays whether each
      // provider's key is present, and the toggle never consulted it. That is
      // this repo's most familiar shape — `client.money` shown on every role
      // while gating nothing, three `channels.config` keys with no reader — a
      // control that looks like it means something beside one that does.
      //
      // WHAT IT ACTUALLY COSTS, so this is not merely tidiness. `providerFor()`
      // THROWS when the key is absent, by deliberate design (16.0.4: an unbuilt
      // provider must fail where the request is built rather than POST a
      // `claude-…` id to api.moonshot.ai). An active keyless provider therefore
      // sits in the failover chain as a live trap: normal traffic never reaches
      // it, and the moment the provider above it cools — Moonshot returned
      // `429 engine overloaded` twice during this same session — the failover
      // lands on it and throws. **The one path that exists to rescue a failing
      // question would itself fail**, and the error would name Anthropic rather
      // than the missing key.
      //
      // Checked against the ENVIRONMENT THIS ROUTE RUNS IN, which is the same
      // process that would make the call — so on Vercel it reads Vercel's own
      // variables and cannot be fooled by a key that exists only on a laptop.
      //
      // SWITCHING OFF IS ALWAYS ALLOWED. The guard is one-directional on
      // purpose: turning a provider off is how you stop a problem, and a check
      // that can block the off switch is worse than no check at all.
      // 16.F.38. Switching a PROVIDER off takes every model under it out of
      // the chain with it — `loadChains()` already reads `model_providers
      // .status`, so this is not a display question, it is what the router
      // will actually do. Rupash: *"when I disabled one provider then the
      // models should also automatically disabled and system should then use
      // other active providers and models."* The second half already happens;
      // this refuses the case where there IS no other active provider left to
      // serve a tier.
      if (next === "inactive") {
        const { data: mine } = await supabase
          .from("models")
          .select("key")
          .eq("provider_key", body.providerKey)
          .eq("status", "active");
        const byTier = await reachableByTier();
        const emptied = tiersEmptiedBy(byTier, new Set((mine ?? []).map((m) => m.key as string)));
        if (emptied.length) {
          return NextResponse.json(
            {
              error:
                `Switching ${body.providerKey} off would leave the ${emptied.join(" and ")} tier with no ` +
                `reachable model — every model serving it belongs to this provider. Activate another ` +
                `provider's model in that tier first.`,
            },
            { status: 400 }
          );
        }
      }

      if (next === "active" && p.api_key_env) {
        const present = (process.env[p.api_key_env as string] ?? "").trim().length > 0;
        if (!present) {
          return NextResponse.json(
            {
              error:
                `${body.providerKey} cannot be activated: ${p.api_key_env} is not set in this environment. ` +
                `Add it to the Vercel project first — an active provider with no key sits in the failover ` +
                `chain and throws the moment anything falls through to it.`,
            },
            { status: 400 }
          );
        }
      }
      const { error } = await audited(
        "model_providers", { key: body.providerKey }, { status: next, updated_at: new Date().toISOString() },
        body.providerKey, "update", { status: next }, { status: p.status }
      );
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      invalidateTierModels();
      return NextResponse.json({ ok: true });
    }

    // ── 16.F.44 — PROVIDER PRIORITY IS EDITABLE, AND THAT IS WHAT MAKES
    //    "WHICH PROVIDER IS DEFAULT" A DECISION RATHER THAN A DEPLOY ────────
    //
    // Rupash: *"we should have clear priority of the providers and their
    // model … if that default provider is disabled (manually) then system
    // should say which is the default provider and model now."*
    //
    // The default is DERIVED — the lowest priority among active providers —
    // so this one number is the whole control. Nothing stores "is default",
    // which is why disabling a provider re-elects the next one with no
    // further edit anywhere.
    case "set_provider_priority": {
      if (!body.providerKey) return NextResponse.json({ error: "providerKey is required" }, { status: 400 });
      const wanted = Number(body.value);
      if (!Number.isInteger(wanted) || wanted < 1) {
        return NextResponse.json({ error: "priority must be a whole number, 1 or more" }, { status: 400 });
      }

      const { data: all } = await supabase.from("model_providers").select("key, priority");
      const me = (all ?? []).find((p) => p.key === body.providerKey);
      if (!me) return NextResponse.json({ error: "No such provider" }, { status: 404 });
      if (me.priority === wanted) return NextResponse.json({ ok: true, unchanged: true });

      // 0185 makes priority UNIQUE, so a naive update trips the index whenever
      // somebody picks a position that is taken — which is the normal case,
      // since reordering means putting one provider where another already is.
      // Resequencing is what a person means by "move it to #1", and doing it
      // here rather than making them clear the slot first is the difference
      // between a control and a puzzle.
      const others = (all ?? [])
        .filter((p) => p.key !== body.providerKey)
        .sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99));
      const ordered = [...others];
      ordered.splice(Math.min(wanted - 1, ordered.length), 0, me);

      // Written to a temporary band first. Postgres checks a unique index per
      // STATEMENT, so shuffling in place collides with the rows not yet moved;
      // parking everything above the range makes the second pass collision-free.
      for (let i = 0; i < ordered.length; i++) {
        const { error } = await supabase
          .from("model_providers")
          .update({ priority: 1000 + i })
          .eq("key", ordered[i].key);
        if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      }
      for (let i = 0; i < ordered.length; i++) {
        const { error } = await audited(
          "model_providers",
          { key: ordered[i].key },
          { priority: i + 1, updated_at: new Date().toISOString() },
          ordered[i].key,
          "update",
          { priority: i + 1 },
          { priority: ordered[i].priority }
        );
        if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      }
      invalidateTierModels();
      return NextResponse.json({ ok: true });
    }

    // ── 16.F.49 — DELETING A MODEL OR A PROVIDER ─────────────────────────
    //
    // Rupash: *"models & provider can't be deleted from backend and we need
    // function to delete the models and providers so that the UI is clean."*
    //
    // SAFE TO DELETE OUTRIGHT, and that was checked rather than assumed.
    // Nothing has a foreign key onto `models.key`, and
    // `model_benchmarks.model_id` is deliberately TEXT rather than an FK
    // (0059) precisely so a historical measurement survives its model being
    // removed. `models.provider_key` cascades from `model_providers`, so
    // deleting a provider takes its models with it — which is why the guard
    // below has to consider all of them at once.
    //
    // THE SAME GUARD AS SWITCHING OFF, because deleting is switching off and
    // then some: a tier left with no reachable model is silently served by
    // `TIER_MODELS` in the code while the console shows nothing in it.
    // Deletion cannot be undone by a toggle, so this is the one place where
    // refusing matters most.
    case "delete_model": {
      if (!body.modelKey) return NextResponse.json({ error: "modelKey is required" }, { status: 400 });
      const { data: m } = await supabase
        .from("models")
        .select("key, status, tier, provider_key, model_id")
        .eq("key", body.modelKey)
        .maybeSingle();
      if (!m) return NextResponse.json({ error: "No such model" }, { status: 404 });

      // Only an ACTIVE model can empty a tier by leaving; an inactive row is
      // already absent from every chain, which is exactly the case Rupash
      // wants cleared away.
      if (m.status === "active") {
        const byTier = await reachableByTier();
        const emptied = tiersEmptiedBy(byTier, new Set([body.modelKey]));
        if (emptied.length) {
          return NextResponse.json(
            {
              error:
                `Deleting this would leave the ${emptied.join(" and ")} tier with no reachable model. ` +
                `Add or activate another model in that tier first — deleting cannot be undone by a toggle.`,
            },
            { status: 400 }
          );
        }
      }

      const { error } = await audited(
        "models", { key: body.modelKey }, {},
        body.modelKey, "delete",
        null,
        { provider_key: m.provider_key, model_id: m.model_id, tier: m.tier, status: m.status },
        "delete"
      );
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      invalidateTierModels();
      return NextResponse.json({ ok: true });
    }

    case "delete_provider": {
      if (!body.providerKey) return NextResponse.json({ error: "providerKey is required" }, { status: 400 });
      const { data: p } = await supabase
        .from("model_providers")
        .select("key, status")
        .eq("key", body.providerKey)
        .maybeSingle();
      if (!p) return NextResponse.json({ error: "No such provider" }, { status: 404 });

      const { data: mine } = await supabase
        .from("models")
        .select("key")
        .eq("provider_key", body.providerKey)
        .eq("status", "active");

      if (p.status === "active") {
        const byTier = await reachableByTier();
        const emptied = tiersEmptiedBy(byTier, new Set((mine ?? []).map((x) => x.key as string)));
        if (emptied.length) {
          return NextResponse.json(
            {
              error:
                `Deleting ${body.providerKey} would leave the ${emptied.join(" and ")} tier with no ` +
                `reachable model — every model serving it belongs to this provider. Add another ` +
                `provider's model there first.`,
            },
            { status: 400 }
          );
        }
      }

      // SAID OUT LOUD RATHER THAN DISCOVERED. The cascade is correct — a model
      // row naming a provider that no longer exists could never be served —
      // but "delete a provider" quietly removing several models is the kind of
      // thing somebody should be told BEFORE it happens, not read in an audit
      // log afterwards. The console asks with this count in hand.
      const { data: all } = await supabase
        .from("models")
        .select("key")
        .eq("provider_key", body.providerKey);

      const { error } = await audited(
        "model_providers", { key: body.providerKey }, {},
        body.providerKey, "delete",
        null,
        { status: p.status, cascaded_models: (all ?? []).length },
        "delete"
      );
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      invalidateTierModels();
      return NextResponse.json({ ok: true, cascadedModels: (all ?? []).length });
    }

    case "toggle_model": {
      if (!body.modelKey) return NextResponse.json({ error: "modelKey is required" }, { status: 400 });
      const { data: m } = await supabase
        .from("models")
        .select("status, tier, fallback_order")
        .eq("key", body.modelKey)
        .maybeSingle();
      if (!m) return NextResponse.json({ error: "No such model" }, { status: 404 });

      const next = m.status === "active" ? "inactive" : "active";

      // 16.F.38. Switching a model OFF may not empty its tier. Switching one
      // ON never can, so the check is one-directional for the same reason the
      // key guard is: the off switch is how you stop a problem.
      if (next === "inactive") {
        const byTier = await reachableByTier();
        const emptied = tiersEmptiedBy(byTier, new Set([body.modelKey]));
        if (emptied.length) {
          return NextResponse.json(
            {
              error:
                `Switching this off would leave the ${emptied.join(" and ")} tier with no reachable model. ` +
                `Activate another model in that tier first — otherwise the built-in fallback in the code ` +
                `answers every question of that shape and the console shows nothing serving it.`,
            },
            { status: 400 }
          );
        }
      }

      const { error } = await audited(
        "models", { key: body.modelKey }, { status: next, updated_at: new Date().toISOString() },
        body.modelKey, "update", { status: next }, { status: m.status }
      );
      if (error) {
        // 23505 here is `idx_models_tier_order`: re-enabling would put two
        // active models at the SAME POSITION in the same tier. Not "the tier is
        // taken" — 0045 dropped that rule when failover chains arrived, and a
        // tier is meant to hold several. Naming the wrong constraint sent
        // people to dismantle a working chain.
        if (error.code === "23505") {
          return NextResponse.json(
            {
              error:
                `Another active model already sits at position ${m.fallback_order ?? "?"} in the "${m.tier}" tier. ` +
                `Give this one a different order, or move the other one — a tier can hold several models, ` +
                `but only one at each position.`,
            },
            { status: 409 }
          );
        }
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      invalidateTierModels();
      return NextResponse.json({ ok: true });
    }

    case "set_tier": {
      if (!body.modelKey) return NextResponse.json({ error: "modelKey is required" }, { status: 400 });
      const tier = body.tier || null;
      if (tier && !["cheap", "medium", "strong"].includes(tier)) {
        return NextResponse.json({ error: `Unknown tier "${tier}"` }, { status: 400 });
      }
      const { data: before } = await supabase.from("models").select("tier").eq("key", body.modelKey).maybeSingle();

      const { error } = await audited(
        "models", { key: body.modelKey }, { tier, updated_at: new Date().toISOString() },
        body.modelKey, "update", { tier }, before
      );
      if (error) {
        if (error.code === "23505") {
          return NextResponse.json(
            {
              error:
                `Another active model already sits at this one's position in the "${tier}" tier. ` +
                `Give this model a different order — a tier holds an ordered CHAIN, so several models ` +
                `may serve it, but only one at each position.`,
            },
            { status: 409 }
          );
        }
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      invalidateTierModels();
      return NextResponse.json({ ok: true });
    }

    case "set_price": {
      const { modelKey, field } = body;
      if (!modelKey || !field) return NextResponse.json({ error: "modelKey and field are required" }, { status: 400 });
      if (!["input_cost_per_mtok", "output_cost_per_mtok"].includes(field)) {
        return NextResponse.json({ error: `Cannot set "${field}"` }, { status: 400 });
      }
      const value = num(body.value);
      if (value === undefined) {
        return NextResponse.json({ error: "Price must be a number, zero or greater." }, { status: 400 });
      }
      const { error } = await audited(
        "models", { key: modelKey }, { [field]: value, updated_at: new Date().toISOString() },
        modelKey, "update", { [field]: value }
      );
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      // No cache drop: prices do not affect routing, only what already-recorded
      // calls are reported to have cost. Existing rows keep the cost stamped on
      // them at the time — see lib/brain/cost.ts for why that is deliberate.
      return NextResponse.json({ ok: true });
    }

    case "add_model": {
      const modelId = (body.modelId ?? "").trim();
      if (!modelId || !body.providerKey) {
        return NextResponse.json({ error: "A provider and a model id are required" }, { status: 400 });
      }
      const inCost = num(body.inCost);
      const outCost = num(body.outCost);
      if (inCost === undefined || outCost === undefined) {
        return NextResponse.json({ error: "Prices must be numbers, zero or greater." }, { status: 400 });
      }
      // ── 16.F.51 — A CHAIN IS BUILT HERE OR IT IS NOT CONFIGURABLE ─────
      //
      // Rupash: *"I should have a option in backend to setup these logics:
      // shouldn't be the hard code."* The routing engine already reads the
      // chain from `models`, so the logic was never hardcoded — but this
      // endpoint could not WRITE the chains he asked for, and a rule you
      // cannot enter is hardcoded from where the administrator sits.
      //
      // Each of his three chains needs one model at more than one
      // complexity (Sonnet leads Medium and backs up Simple and Complex).
      // 0185 widened the uniqueness constraint to (provider, model, tier)
      // for exactly that. The key derivation below did not follow, so the
      // second row was refused as a duplicate of the first.
      const tier = (body.tier ?? "").trim() || null;
      if (tier && !["cheap", "medium", "strong"].includes(tier)) {
        return NextResponse.json({ error: `Unknown complexity "${tier}"` }, { status: 400 });
      }
      let order: number | null = null;
      if (body.order != null && String(body.order).trim() !== "") {
        const n = Number(body.order);
        if (!Number.isFinite(n) || n < 1) {
          return NextResponse.json({ error: "Position must be 1 or higher." }, { status: 400 });
        }
        order = Math.floor(n);
      }
      if (order !== null && !tier) {
        return NextResponse.json(
          { error: "A position needs a complexity to be a position within." },
          { status: 400 }
        );
      }

      // Derive the key so there is one field to get wrong, not two — and
      // qualify it by tier, because the model id alone stopped identifying a
      // ROW the moment one model could serve several complexities. Untiered
      // rows keep the bare slug: they are "registered but not routed", of
      // which there can only be one per model anyway.
      const slug = modelId.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      const key = tier ? `${slug}-${tier}` : slug;

      // A dedicated function (0154, admin_models_create), not
      // admin_audited_write: the row's own identity — key, provider_key,
      // model_id, name — can never be added to admin_writable_fields without
      // also making it SETtable on an existing row through the generic update
      // path, which is exactly the key-as-field hazard 0076 built separate
      // allowlists to prevent. `tier` is left unset (NULL) on purpose: a
      // newly registered model should be benchmarked before it answers
      // anything, and defaulting it onto a tier would take that decision away
      // from whoever added it.
      const { error } = await supabase.rpc("admin_models_create", {
        p_key: key,
        p_provider_key: body.providerKey,
        p_model_id: modelId,
        p_name: (body.name ?? "").trim() || modelId,
        p_input_cost_per_mtok: inCost,
        p_output_cost_per_mtok: outCost,
        // FALSE on creation (0093): an unbenchmarked model should claim
        // nothing. The failure this avoids is not an API error but a model
        // that ACCEPTS tool definitions, ignores them, and answers fluently
        // from no data at all. Turned on from the console once someone has
        // checked.
        p_supports_tools: false,
        p_actor_type: "employee",
        p_actor_id: actorId,
        p_tier: tier,
        p_fallback_order: order,
      });
      if (error) {
        if (error.code === "23505") {
          // Three different collisions reach here and they need different
          // sentences, because "already registered" was the message that made
          // the tier-qualified key look like a duplicate model for as long as
          // it did. Postgres names the constraint; use it.
          const c = error.message ?? "";
          if (/provider_tier_order/.test(c)) {
            return NextResponse.json(
              {
                error:
                  `Another active model already holds position ${order} in the ${tier} chain for ` +
                  `this provider. Each position is one slot — give this one a different position.`,
              },
              { status: 409 }
            );
          }
          return NextResponse.json(
            {
              error: tier
                ? `"${modelId}" is already registered for ${tier} under this provider.`
                : `"${modelId}" is already registered.`,
            },
            { status: 409 }
          );
        }
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      // The chain changed, so the cached tier→model map is stale. add_model
      // never dropped it because it never wrote a routable row; it can now.
      invalidateTierModels();
      return NextResponse.json({ ok: true });
    }

    case "set_order": {
      if (!body.modelKey) return NextResponse.json({ error: "modelKey is required" }, { status: 400 });
      const raw = body.value;
      let order: number | null = null;
      if (raw != null && String(raw).trim() !== "") {
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 1) {
          return NextResponse.json({ error: "Order must be 1 or higher, or blank for never auto-selected." }, { status: 400 });
        }
        order = Math.floor(n);
      }
      const { error } = await audited(
        "models", { key: body.modelKey }, { fallback_order: order, updated_at: new Date().toISOString() },
        body.modelKey, "update", { fallback_order: order }
      );
      if (error) {
        if (error.code === "23505") {
          return NextResponse.json(
            { error: `Another active model in that tier already holds position ${order}. Two models in one slot would make the choice depend on row order.` },
            { status: 409 }
          );
        }
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
      invalidateTierModels();
      return NextResponse.json({ ok: true });
    }

    case "set_capability": {
      const { modelKey, field } = body;
      if (!modelKey || !field) {
        return NextResponse.json({ error: "modelKey and field are required" }, { status: 400 });
      }
      if (!["supports_tools", "min_completion_tokens"].includes(field)) {
        return NextResponse.json({ error: `Cannot set "${field}"` }, { status: 400 });
      }

      let value: boolean | number | null = null;
      // Captured in the branch that knows it. Re-testing `field` at the return
      // does not re-narrow `value`, and TS is right to complain about that.
      let toolsTurnedOff = false;
      if (field === "supports_tools") {
        // NOT NULL in the schema, so there is no "unset" — the question always
        // has an answer and the console must give one.
        if (typeof body.value !== "boolean") {
          return NextResponse.json({ error: "supports_tools must be true or false." }, { status: 400 });
        }
        value = body.value;
        toolsTurnedOff = body.value === false;
      } else {
        const raw = body.value === "" ? null : body.value;
        if (raw != null) {
          const n = Number(raw);
          if (!Number.isFinite(n) || n <= 0) {
            return NextResponse.json(
              { error: "The floor must be a positive number of tokens, or blank if unknown." },
              { status: 400 }
            );
          }
          value = n;
        }
      }

      const { data: before } = await supabase
        .from("models")
        .select("supports_tools, min_completion_tokens")
        .eq("key", modelKey)
        .maybeSingle();

      const { error } = await audited(
        "models", { key: modelKey }, { [field]: value, updated_at: new Date().toISOString() },
        modelKey, "update", { [field]: value }, before
      );
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });

      // Both capabilities change WHICH MODEL ANSWERS: `supports_tools` filters
      // the pick for any request carrying tools, and the token floor is applied
      // from the picked row. Same reasoning as a quota change, and unlike a
      // price change, which affects only reporting.
      invalidateTierModels();

      return NextResponse.json({
        ok: true,
        ...(toolsTurnedOff
          ? {
              note:
                "This model will no longer be offered for any request carrying tools — " +
                "which is every real question. It can still serve the complexity classifier.",
            }
          : {}),
      });
    }

    case "set_quota": {
      const { modelKey, field } = body;
      if (!modelKey || !field) return NextResponse.json({ error: "modelKey and field are required" }, { status: 400 });
      if (!["quota_amount", "quota_unit", "quota_window"].includes(field)) {
        return NextResponse.json({ error: `Cannot set "${field}"` }, { status: 400 });
      }

      let value: string | number | null = body.value ?? null;
      if (value === "") value = null;

      if (field === "quota_amount" && value != null) {
        const n = Number(value);
        if (!Number.isFinite(n) || n <= 0) {
          return NextResponse.json({ error: "The quota must be a positive number, or blank for unmetered." }, { status: 400 });
        }
        value = n;
      }
      if (field === "quota_unit" && value != null && !["tokens", "requests", "usd"].includes(String(value))) {
        return NextResponse.json({ error: "Unit must be tokens, requests or usd." }, { status: 400 });
      }
      if (
        field === "quota_window" &&
        value != null &&
        !["rolling_4h", "rolling_24h", "daily", "monthly", "none"].includes(String(value))
      ) {
        return NextResponse.json({ error: "Unknown refill window." }, { status: 400 });
      }

      const { data: before } = await supabase
        .from("models")
        .select("quota_amount, quota_unit, quota_window")
        .eq("key", modelKey)
        .maybeSingle();

      const { error } = await audited(
        "models", { key: modelKey }, { [field]: value, updated_at: new Date().toISOString() },
        modelKey, "update", { [field]: value }, before
      );
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });

      // Quota changes affect ROUTING — a model that just gained a limit may
      // already be over it — so the cache has to go, unlike a price change.
      invalidateTierModels();

      // A quota without a unit counts nothing and silently never trips, which
      // looks configured and is not. Say so rather than leaving it half-set.
      const merged = { ...before, [field]: value } as Record<string, unknown>;
      const incomplete = merged.quota_amount != null && (!merged.quota_unit || !merged.quota_window);
      return NextResponse.json({
        ok: true,
        ...(incomplete
          ? { note: "Set the unit and the refill window too — a quota missing either never trips, which looks configured and is not." }
          : {}),
      });
    }

    case "set_limit": {
      const { assistantKey, field } = body;
      if (!assistantKey || !field) {
        return NextResponse.json({ error: "assistantKey and field are required" }, { status: 400 });
      }
      const allowed = ["rate_limit_per_hour", "spend_cap_usd", "spend_cap_action"];
      if (!allowed.includes(field)) {
        return NextResponse.json({ error: `Cannot set "${field}"` }, { status: 400 });
      }

      let value: string | number | null;
      if (field === "spend_cap_action") {
        if (!["alert", "refuse"].includes(String(body.value))) {
          return NextResponse.json({ error: "Must be 'alert' or 'refuse'" }, { status: 400 });
        }
        value = String(body.value);
      } else if (field === "rate_limit_per_hour") {
        const n = Number(body.value);
        // A rate limit of zero would refuse everybody while looking like a
        // number somebody meant, which is the worst kind of setting.
        if (!Number.isFinite(n) || n < 1) {
          return NextResponse.json({ error: "The rate limit must be at least 1." }, { status: 400 });
        }
        value = Math.floor(n);
      } else {
        const n = num(body.value ?? null);
        if (n === undefined) {
          return NextResponse.json({ error: "The cap must be a number, or blank for no cap." }, { status: 400 });
        }
        value = n;
      }

      const { data: before } = await supabase
        .from("assistants")
        .select("rate_limit_per_hour, spend_cap_usd, spend_cap_action")
        .eq("key", assistantKey)
        .maybeSingle();

      const { error } = await audited(
        "assistants", { key: assistantKey }, { [field]: value },
        assistantKey, "update", { [field]: value }, before
      );
      if (error) return NextResponse.json({ error: error.message }, { status: 400 });
      return NextResponse.json({ ok: true });
    }

    default:
      return NextResponse.json({ error: `Unknown action: ${body.action}` }, { status: 400 });
  }
}
