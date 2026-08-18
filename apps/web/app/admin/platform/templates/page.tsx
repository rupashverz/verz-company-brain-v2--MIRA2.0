import { supabaseService } from "@/lib/supabase";
import { requireAdmin } from "@/lib/admin/guard";
import { PageHeader } from "@/components/ui/section";
import { Panel, Callout } from "@/components/ui/panel";
import { TemplatesEditor, type TemplateRow } from "./templates-editor";

export const dynamic = "force-dynamic";

/**
 * Message templates — what the Brain says when it messages a person.
 * Roadmap §2.12.5, migration 0063.
 *
 * Rupash decided this on 2026-08-18: Laravel's templates are not touched, and
 * this system owns its own. What lives here is OUTBOUND CONTENT — a digest, an
 * alert, an email once there is a provider. What deliberately does not is the
 * console's own success and error messages, which belong in code where they can
 * be reviewed in a diff, and MIRA's refusals, which stay hardcoded because
 * "no model produces them" is a security property rather than a style.
 */
export default async function TemplatesPage() {
  await requireAdmin();

  const supabase = supabaseService();
  const { data: rows, error } = await supabase
    .from("message_templates")
    .select("key, name, description, channel, subject, body, variables, enabled, updated_at, updated_by")
    .order("key");

  const editorIds = [...new Set((rows ?? []).map((r) => r.updated_by).filter(Boolean))];
  const { data: editors } = editorIds.length
    ? await supabase.from("employees").select("id, full_name").in("id", editorIds)
    : { data: [] };
  const editorName = Object.fromEntries((editors ?? []).map((e) => [e.id, e.full_name]));

  const templates: TemplateRow[] = (rows ?? []).map((r) => ({
    key: r.key,
    name: r.name,
    description: r.description,
    channel: r.channel,
    subject: r.subject,
    body: r.body,
    variables: (r.variables ?? []) as string[],
    enabled: r.enabled,
    updated_at: r.updated_at,
    updated_by_name: editorName[r.updated_by ?? ""] ?? null,
  }));

  return (
    <>
      <PageHeader
        title="Message templates"
        description="What the Brain says when it messages a person. Edited here rather than deployed, previewed before it goes out, and every change recorded in the audit log."
      />

      {error && (
        <Callout tone="danger" className="mb-4">
          Could not read the templates: {error.message}. If this says the relation does not exist,
          migration 0063 has not been applied yet.
        </Callout>
      )}

      <TemplatesEditor templates={templates} />

      <Panel className="mt-4" title="What is deliberately not here" bodyClassName="p-3">
        <ul className="flex max-w-3xl flex-col gap-1.5 text-[13px] leading-relaxed text-muted-foreground">
          <li>
            <strong className="text-foreground">Laravel&apos;s renewal emails.</strong> Untouched, by
            your decision. Nothing in this system reads or writes them, so the read-only rule keeps
            its no-exceptions form.
          </li>
          <li>
            <strong className="text-foreground">The console&apos;s own messages.</strong> Success and
            error text lives in code, where it can be reviewed in a diff and tested. Copy in a
            database changes behaviour with no deploy trail.
          </li>
          <li>
            <strong className="text-foreground">MIRA&apos;s refusals.</strong> Hardcoded, and that is
            a security property: an unauthorised person must not be able to influence what they are
            told, and a refusal that can be edited is a refusal that can be softened.
          </li>
          <li>
            <strong className="text-foreground">Email delivery.</strong> No provider, no verified
            sender domain, no key. An email template can be written and previewed here; sending it
            needs an account and a cost decision.
          </li>
        </ul>
      </Panel>
    </>
  );
}
