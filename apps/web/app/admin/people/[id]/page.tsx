import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Check, Minus } from "lucide-react";
import { supabaseService } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin/guard";
import { PageHeader } from "@/components/ui/section";
import { Panel } from "@/components/ui/panel";
import { Stat, StatRow } from "@/components/ui/stat";
import { Badge } from "@/components/ui/badge";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { cn, when, whenDate } from "@/lib/ui";

export const dynamic = "force-dynamic";

/**
 * One person: what they can do, where each of those came from, and what they
 * have actually done. Roadmap §2.11.3.1, and it closes §2.2.9.
 *
 * WHY PROVENANCE IS THE POINT OF THIS PAGE. The People list already shows the
 * resolved set — the seven squares — and resolved is the number that matters
 * for access. What it cannot show is WHY: whether Money is on because the
 * person's role carries it, or because somebody granted it to them personally
 * eighteen months ago and nobody remembers. Those two look identical on the
 * list and need completely different action, and the second is exactly the
 * thing that surprises people during an access review.
 *
 * So each capability is stated with its source, and a per-person override is
 * called out rather than blended in.
 *
 * REFUSALS ARE HERE TOO, matched on the Lark open_id. Somebody turned away does
 * not report "I lack the renewals capability"; they say the bot is broken. This
 * is the page where those two become distinguishable for one named person.
 */
export default async function PersonDetailPage({ params }: { params: { id: string } }) {
  await requireAdmin();

  const supabase = supabaseService();

  const { data: person } = await supabase
    .from("employees")
    .select(
      "id, full_name, email, role_key, is_super_admin, active, lark_open_id, last_seen_at, question_count, active_locked, active_note, active_changed_at, created_at, updated_at"
    )
    .eq("id", params.id)
    .maybeSingle();
  if (!person) notFound();

  const [
    { data: capabilities },
    { data: roleCaps },
    { data: adjustments },
    { data: emails },
    { data: role },
    { data: conversations },
    { data: history },
  ] = await Promise.all([
    supabase.from("capabilities").select("key, label, description").order("sort_order"),
    person.role_key
      ? supabase.from("role_capabilities").select("capability_key").eq("role_key", person.role_key)
      : Promise.resolve({ data: [] as { capability_key: string }[] }),
    supabase
      .from("employee_adjustments")
      .select("capability_key, effect, reason, created_at, channel_key")
      .eq("employee_id", params.id),
    supabase.from("employee_emails").select("email, is_primary, source").eq("employee_id", params.id),
    person.role_key
      ? supabase.from("roles").select("key, name").eq("key", person.role_key).maybeSingle()
      : Promise.resolve({ data: null }),
    supabase
      .from("ai_conversations")
      .select("id, question, channel, model_used, rating, cost_usd, created_at")
      .eq("requested_by_employee_id", params.id)
      .order("created_at", { ascending: false })
      .limit(25),
    supabase
      .from("audit_logs")
      .select("id, actor_id, action, before, after, created_at")
      .eq("entity_table", "employees")
      .eq("entity_id", params.id)
      .order("created_at", { ascending: false })
      .limit(20),
  ]);

  // Refusals are recorded against the Lark sender, not the employee id, because
  // the whole point of a refusal is that identity resolution declined to
  // produce one. Matched on open_id, and skipped entirely when there is none.
  const { data: refusals } = person.lark_open_id
    ? await supabase
        .from("lark_events")
        .select("event_id, created_at, question, error")
        .eq("status", "rejected")
        .eq("sender_id", person.lark_open_id)
        .order("created_at", { ascending: false })
        .limit(15)
    : { data: [] };

  const roleSet = new Set((roleCaps ?? []).map((r) => r.capability_key));
  const adjustmentFor = (key: string) => (adjustments ?? []).find((a) => a.capability_key === key);

  /**
   * Resolved exactly the way `employee_capabilities()` resolves it: the role's
   * set, plus per-person grants, minus per-person denies, with a super admin
   * holding everything regardless. Stated here rather than re-derived loosely,
   * because a page that disagrees with the resolver is worse than no page.
   */
  const resolved = (capabilities ?? []).map((c) => {
    const adj = adjustmentFor(c.key);
    const fromRole = roleSet.has(c.key);
    const on = person.is_super_admin ? true : adj ? adj.effect === "grant" : fromRole;
    const source = person.is_super_admin
      ? "super admin holds everything"
      : adj
        ? adj.effect === "grant"
          ? "granted to this person"
          : "denied for this person"
        : fromRole
          ? `from the ${role?.name ?? person.role_key} role`
          : "not in the role";
    return { ...c, on, source, override: Boolean(adj), reason: adj?.reason ?? null };
  });

  const rated = (conversations ?? []).filter((c) => c.rating != null);
  const spend = (conversations ?? []).reduce((n, c) => n + Number(c.cost_usd ?? 0), 0);

  return (
    <>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            {person.full_name}
            {person.is_super_admin && <Badge tone="success">super admin</Badge>}
            {!person.active && <Badge tone="danger">inactive</Badge>}
          </span>
        }
        description={
          (emails ?? []).map((m) => m.email).join(" · ") || person.email || "No email address on record."
        }
        actions={
          <Link href="/admin/people" className="inline-flex items-center gap-1 text-xs text-brand hover:underline">
            <ArrowLeft className="size-3" /> All people
          </Link>
        }
      />

      <StatRow>
        <Stat
          value={person.question_count ?? 0}
          label="questions asked"
          note={person.last_seen_at ? `last seen ${whenDate(person.last_seen_at)}` : "never used MIRA"}
        />
        <Stat value={resolved.filter((c) => c.on).length} secondary={`/ ${resolved.length}`} label="capabilities" />
        <Stat
          value={(refusals ?? []).length}
          label="times refused"
          tone={(refusals ?? []).length ? "warning" : "neutral"}
          note="A refusal and an outage look the same from a chat window."
        />
        <Stat value={`$${spend.toFixed(3)}`} label="spent on their answers" />
      </StatRow>

      {/* ---- Capabilities, with provenance ---- */}
      <Panel
        className="mt-4"
        title="What they can do"
        count={`${resolved.filter((c) => c.on).length} of ${resolved.length}`}
        description="Resolved the same way the resolver does it: the role's set, plus per-person grants, minus per-person denies. A super admin holds everything regardless."
      >
        <TableWrap flush>
          <Table>
            <THead>
              <tr>
                {["Capability", "", "Where it comes from", "Why"].map((h, i) => (
                  <TH key={i}>{h}</TH>
                ))}
              </tr>
            </THead>
            <TBody>
              {resolved.map((c) => (
                <TR key={c.key}>
                  <TD className="font-medium">{c.label}</TD>
                  <TD>
                    <span
                      className={cn(
                        "inline-flex size-5 items-center justify-center rounded",
                        c.on ? "bg-success-muted text-success" : "text-muted-foreground/40"
                      )}
                    >
                      {c.on ? <Check className="size-3.5" /> : <Minus className="size-3" />}
                      <span className="sr-only">{c.on ? "granted" : "not granted"}</span>
                    </span>
                  </TD>
                  <TD className="text-xs">
                    {c.override ? (
                      <Badge tone="warning" dot={false}>
                        {c.source}
                      </Badge>
                    ) : (
                      <span className="text-muted-foreground">{c.source}</span>
                    )}
                  </TD>
                  <TD className="text-xs text-muted-foreground">{c.reason ?? ""}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </TableWrap>
      </Panel>

      {/* ---- What they asked ---- */}
      <Panel
        className="mt-4"
        title="Recent questions"
        count={(conversations ?? []).length}
        description={`${rated.length} of these were rated. Unrated is not approval.`}
      >
        <TableWrap flush>
          <Table>
            <TBody>
              {!conversations?.length && (
                <tr>
                  <TD className="py-6 text-center text-muted-foreground">
                    They have never asked MIRA anything.
                  </TD>
                </tr>
              )}
              {(conversations ?? []).map((c) => (
                <TR key={c.id}>
                  <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                    {when(c.created_at)}
                  </TD>
                  <TD className="text-xs text-muted-foreground">{c.channel}</TD>
                  <TD className="max-w-[420px]">{c.question}</TD>
                  <TD>
                    {c.rating === 1 ? (
                      <Badge tone="success" dot={false}>
                        helpful
                      </Badge>
                    ) : c.rating === -1 ? (
                      <Badge tone="danger" dot={false}>
                        unhelpful
                      </Badge>
                    ) : (
                      <span className="text-xs text-muted-foreground/60">unrated</span>
                    )}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </TableWrap>
      </Panel>

      {/* ---- Refusals ---- */}
      {person.lark_open_id ? (
        <Panel className="mt-4" title="Times they were refused" count={(refusals ?? []).length}>
          <TableWrap flush>
            <Table>
              <TBody>
                {!refusals?.length && (
                  <tr>
                    <TD className="py-6 text-center text-muted-foreground">
                      Never refused.
                    </TD>
                  </tr>
                )}
                {(refusals ?? []).map((r) => (
                  <TR key={r.event_id}>
                    <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                      {when(r.created_at)}
                    </TD>
                    <TD className="max-w-[320px] text-xs">{r.question ?? "—"}</TD>
                    <TD className="max-w-[420px] text-xs text-danger">{r.error}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </TableWrap>
        </Panel>
      ) : (
        <Panel className="mt-4" title="Times they were refused">
          <p className="p-3 text-[13px] text-muted-foreground">
            Refusals are recorded against a Lark <code>open_id</code>, and this person has none on
            record, so none can be attributed to them here. They arrive by themselves the first time
            somebody messages MIRA.
          </p>
        </Panel>
      )}

      {/* ---- Record history ---- */}
      <Panel
        className="mt-4"
        title="History"
        count={(history ?? []).length}
        description="Every change made to this record, from the append-only audit log."
      >
        <TableWrap flush>
          <Table>
            <TBody>
              {!history?.length && (
                <tr>
                  <TD className="py-6 text-center text-muted-foreground">
                    Nothing recorded. They arrived with a sync and nobody has edited them by hand.
                  </TD>
                </tr>
              )}
              {(history ?? []).map((h) => {
                const before = (h.before ?? {}) as Record<string, unknown>;
                const after = (h.after ?? {}) as Record<string, unknown>;
                const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
                  (k) => JSON.stringify(before[k]) !== JSON.stringify(after[k])
                );
                return (
                  <TR key={h.id}>
                    <TD className="whitespace-nowrap text-xs text-muted-foreground tabular">
                      {when(h.created_at)}
                    </TD>
                    <TD className="text-xs">{h.action}</TD>
                    <TD className="text-xs">
                      {keys.length === 0 ? (
                        <span className="text-muted-foreground">no field-level detail</span>
                      ) : (
                        keys.map((k) => (
                          <div key={k}>
                            <code className="text-muted-foreground">{k}</code>{" "}
                            <span className="text-danger">{JSON.stringify(before[k]) ?? "—"}</span> →{" "}
                            <span className="text-success">{JSON.stringify(after[k]) ?? "—"}</span>
                          </div>
                        ))
                      )}
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </TableWrap>
      </Panel>

      {person.active_locked && (
        <p className="mt-4 max-w-3xl text-xs leading-relaxed text-muted-foreground">
          Their active state was set by hand, so the nightly Lark sync leaves them alone.
          {person.active_note ? ` Reason given: “${person.active_note}”.` : " No reason was given."}{" "}
          Hand them back to the sync from the People list.
        </p>
      )}
    </>
  );
}
