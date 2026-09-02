import { supabaseService } from "@/lib/supabase";
import { RolesTable } from "./roles-table";
import { requireAdmin } from "@/lib/admin/guard";
import { PageHeader } from "@/components/ui/section";

export const dynamic = "force-dynamic";

/**
 * Roles — the matrix, so "who can see what" is one glance rather than seven
 * lookups, and editable so the seeded set is a starting position rather than
 * a decision made for Verz by whoever wrote the migration.
 */
export default async function RolesPage() {
  // Guarded here as well as in the layout: a shared layout is not
  // re-rendered on client-side navigation, so a check that lives only
  // there stops running after the first load (§2.10.1.3).
  await requireAdmin();

  const supabase = supabaseService();

  const [
    { data: capabilities },
    { data: roles },
    { data: rc },
    { data: ra },
    { data: counts },
    { data: assistants },
  ] =
    await Promise.all([
      supabase.from("capabilities").select("key, label, description").order("sort_order"),
      supabase.from("roles").select("key, name, description, is_system, is_default").order("key"),
      supabase.from("role_capabilities").select("role_key, capability_key"),
      supabase.from("role_assistants").select("role_key, assistant_key"),
      supabase.from("employees").select("role_key"),
      // 16.F.27 retired seven of the eight agents and left `role_assistants`
      // intact as the rollback record — correctly. But this page joined on the
      // KEY alone, so every role listed eight agents of which seven no longer
      // answer, and the screen read as outdated. It was: the DATA is a rollback
      // record and the PAGE was presenting it as current reach.
      supabase.from("assistants").select("key, name, status"),
    ]);

  const assistantsByRole: Record<string, string[]> = {};
  for (const r of ra ?? []) {
    assistantsByRole[r.role_key] = [...(assistantsByRole[r.role_key] ?? []), r.assistant_key];
  }
  const peopleByRole: Record<string, number> = {};
  for (const e of counts ?? []) {
    if (e.role_key) peopleByRole[e.role_key] = (peopleByRole[e.role_key] ?? 0) + 1;
  }

  return (
    <>
      <PageHeader
        title="Roles"
        description={
          <>
            A role is a set of <strong className="text-foreground">capabilities</strong> and the
            assistants they apply to. There are seven capabilities on purpose, few enough to hold in
            your head. When a new tool is added it joins an existing capability, so every role that
            already has it picks the tool up and nothing here needs revisiting.
          </>
        }
      />

      <RolesTable
        roles={roles ?? []}
        capabilities={capabilities ?? []}
        roleCapabilities={rc ?? []}
        assistantsByRole={assistantsByRole}
        assistants={(assistants ?? []) as Array<{ key: string; name: string; status: string }>}
        peopleByRole={peopleByRole}
      />

      <p className="mt-6 max-w-3xl text-xs leading-relaxed text-muted-foreground">
        <strong className="text-foreground">Staff</strong> is the default — what every new joiner gets without anyone choosing.
        That makes it the role most likely to be wrong for longest, so it is deliberately useful but
        not privileged: enough to answer what Verz does for a client, what is expiring, what they
        last raised and how a process works — and not contract values, prices or service-credit
        balances. Someone who needs those gets Maintenance or Sales, which is a decision somebody
        makes rather than a default nobody reviewed.
        <br />
        <br />
        <strong className="text-foreground">Suspended</strong> holds no capabilities — that is how someone is banned, using the
        same mechanism as everything else rather than a separate flag to remember.
      </p>
    </>
  );
}
