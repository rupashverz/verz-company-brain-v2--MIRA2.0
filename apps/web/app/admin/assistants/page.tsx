import Link from "next/link";
import { Panel } from "@/components/ui/panel";
import { ArrowRight } from "lucide-react";
import { supabaseService } from "@/lib/supabase";
import { NewAssistant } from "./new-assistant";
import { requireAdmin } from "@/lib/admin/guard";
import { PageHeader, SectionHeader } from "@/components/ui/section";
import { Badge } from "@/components/ui/badge";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";

export const dynamic = "force-dynamic";

/**
 * Every assistant, and the button that makes the next one.
 *
 * Rupash, repeatedly: "there may be many such agents in future like MIRA, TIRA
 * etc... Think from future and scalable point of view as well so that you need
 * not to change the design later."
 *
 * This page is the test of whether that actually holds. If adding TIRA needs a
 * migration, a new route file or a code change anywhere, the answer is no and
 * the claim was decoration. Everything an assistant is — its channels, tools,
 * groups, prompt, the roles that reach it — is already rows keyed by
 * `assistant_key`, so creating one is an INSERT and the detail page at
 * `[key]` renders it with no new file.
 */
export default async function AssistantsPage() {
  // Guarded here as well as in the layout: a shared layout is not
  // re-rendered on client-side navigation, so a check that lives only
  // there stops running after the first load (§2.10.1.3).
  await requireAdmin();

  const supabase = supabaseService();

  const [{ data: assistants }, { data: channels }, { data: tools }, { data: chats }, { data: roleLinks }, { data: roles }, { data: departments }] =
    await Promise.all([
      // department_key since 16.F.18 -- a NOT NULL FK to departments (0129),
      // read but never shown until now.
      supabase.from("assistants").select("key, name, description, status, department_key").order("key"),
      // assistant_key is nullable since 16.F.1 (0147) -- a row with it NULL
      // is a routing door, not a bug. The `=== a.key` filter below simply
      // never matches such a row for any real agent, so it does not appear
      // under anyone's Channels column here. That is a display gap, not a
      // crash: this screen has no "unbound channels" section yet (see the
      // open item at /admin/assistants/[key]/channels/[channelKey] named in
      // docs/ARCHITECTURE_REVIEW.md), and none exists in the database today
      // for it to hide.
      supabase.from("channels").select("assistant_key, kind, status"),
      supabase.from("assistant_tools").select("assistant_key, enabled"),
      supabase.from("assistant_chats").select("assistant_key, status"),
      supabase.from("role_assistants").select("assistant_key, role_key"),
      supabase.from("roles").select("key, name").order("key"),
      supabase.from("departments").select("key, name, status").order("key"),
    ]);

  // assistant_key: string | null because channels.assistant_key is nullable
  // (16.F.1) -- tools/chats/role_assistants' own assistant_key columns are
  // unaffected and still always a real string, so this only widens what the
  // helper ACCEPTS. A null never equals a real a.key, so it is excluded the
  // same way it always was.
  const count = <T extends { assistant_key: string | null }>(rows: T[] | null, key: string, pred?: (r: T) => boolean) =>
    (rows ?? []).filter((r) => r.assistant_key === key && (!pred || pred(r))).length;

  // RETIRED AGENTS ARE NOT PART OF THE ROSTER (16.F.27, 2026-08-30).
  //
  // 0179 retired the seven specialists, and this page went on listing all
  // eight under "Maintenance" with a grey `retired` badge. Technically honest
  // and practically wrong: Rupash read the page and asked why there are still
  // many assistants — which is the exact confusion the retirement was carried
  // out to remove. **A status badge is not a hierarchy.** Eight rows in the
  // department's own panel says "this department has eight agents" louder than
  // a badge says otherwise.
  //
  // They are SEPARATED, not hidden. `ai_conversations.assistant_key` carries
  // no FK precisely so a retired agent's history survives (0092), and 123 real
  // answers still point at these keys — /admin/platform links to
  // `/admin/assistants/[key]` for them, so dropping the rows would break
  // navigation into that history. Own panel, at the bottom, saying what it is.
  const departmentList = departments ?? [];
  const knownDeptKeys = new Set(departmentList.map((d) => d.key));
  const live = (assistants ?? []).filter((a) => a.status === "active");
  const retired = (assistants ?? []).filter((a) => a.status !== "active");

  // department_key is a NOT NULL FK, so an orphan should be structurally
  // impossible -- kept anyway rather than silently dropped by a plain
  // `.filter(a.department_key === d.key)` per department, the same "an
  // absent row must be visible, never equivalent to zero" rule this repo
  // applies everywhere else (CP8, unrated-never-neutral, an erroring tool
  // looking like an empty one).
  const orphaned = live.filter((a) => !knownDeptKeys.has(a.department_key));
  const groups = [
    ...departmentList.map((d) => ({
      key: d.key,
      name: d.name,
      status: d.status,
      rows: live.filter((a) => a.department_key === d.key),
    })),
    ...(orphaned.length
      ? [{ key: "__orphaned__", name: "No department on file", status: null, rows: orphaned }]
      : []),
  ];

  function assistantRow(a: { key: string; name: string; description: string | null; status: string }) {
    return (
      <TR key={a.key}>
        <TD>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/admin/assistants/${a.key}`}
              className="font-display text-sm font-semibold text-brand hover:underline"
            >
              {a.name}
            </Link>
            <Badge tone={a.status === "active" ? "success" : "neutral"}>{a.status}</Badge>
          </div>
          <p className="mt-1 max-w-[380px] text-xs leading-relaxed text-muted-foreground">
            {a.description}
          </p>
        </TD>
        <TD className="text-muted-foreground">
          {(channels ?? [])
            .filter((c) => c.assistant_key === a.key)
            .map((c) => c.kind)
            .join(", ") || <Badge tone="warning">none</Badge>}
        </TD>
        <TD className="text-muted-foreground tabular">
          {count(tools, a.key, (t) => (t as { enabled: boolean }).enabled)} of {count(tools, a.key)}
        </TD>
        <TD className="text-muted-foreground tabular">
          {count(chats, a.key, (c) => (c as { status: string }).status === "approved")} approved
        </TD>
        <TD className="text-muted-foreground tabular">
          {count(roleLinks, a.key) || <Badge tone="warning">no roles</Badge>}
        </TD>
        <TD>
          <Link
            href={`/admin/assistants/${a.key}`}
            className="inline-flex items-center gap-1 whitespace-nowrap text-xs text-brand hover:underline"
          >
            Configure <ArrowRight className="size-3" />
          </Link>
        </TD>
      </TR>
    );
  }

  return (
    <>
      <PageHeader
        title="Assistants"
        description="Each one is a set of rows, not a set of files. Adding TIRA needs no migration and no deploy, which is the point of keeping every per-assistant thing keyed by assistant rather than global."
      />

      {groups.map((g) => (
        <Panel
          key={g.key}
          title={
            g.status && g.status !== "active" ? (
              <span className="flex items-center gap-2">
                {g.name} <Badge tone="neutral">{g.status}</Badge>
              </span>
            ) : (
              g.name
            )
          }
          count={g.rows.length}
        >
          <TableWrap flush>
            <Table>
              <THead>
                <tr>
                  {["Assistant", "Channels", "Tools", "Groups", "Reachable by", ""].map((h, i) => (
                    <TH key={i}>{h}</TH>
                  ))}
                </tr>
              </THead>
              <TBody>{g.rows.map(assistantRow)}</TBody>
            </Table>
          </TableWrap>
        </Panel>
      ))}

      {retired.length > 0 && (
        <Panel
          title="Retired"
          description="Kept because their answers are. Retiring an agent never removes the questions it answered — ai_conversations.assistant_key carries no foreign key for exactly this reason — so these rows stay reachable from the history that points at them. They answer nothing new: no door routes to them, and every tool they held is held by MIRA."
          count={retired.length}
        >
          <TableWrap flush>
            <Table>
              <THead>
                <tr>
                  {["Assistant", "Channels", "Tools", "Groups", "Reachable by", ""].map((h, i) => (
                    <TH key={i}>{h}</TH>
                  ))}
                </tr>
              </THead>
              <TBody>{retired.map(assistantRow)}</TBody>
            </Table>
          </TableWrap>
        </Panel>
      )}

      <NewAssistant
        roles={roles ?? []}
        departments={departmentList}
        existingKeys={(assistants ?? []).map((a) => a.key)}
      />

      <p className="mt-6 max-w-3xl text-xs leading-relaxed text-muted-foreground">
        A new assistant starts with <strong className="text-foreground">no tools and no roles</strong>,
        which means it can be reached by nobody and can read nothing until somebody decides otherwise.
        That is deliberate: an assistant that arrives already able to read client contracts is a
        security decision made by whoever clicked a button, rather than by whoever thought about it.
      </p>
    </>
  );
}
