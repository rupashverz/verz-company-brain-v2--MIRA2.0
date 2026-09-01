import { notFound } from "next/navigation";
import { TableWrap, Table, THead, TBody, TR, TH, TD } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/section";

/**
 * A visual QC harness for the table primitives — DEV ONLY.
 *
 * ── WHY THIS EXISTS, AND WHY IT IS NOT A TEST ─────────────────────────────
 *
 * Every screen worth checking at 375px lives under `/admin`, which is behind
 * Supabase magic-link auth. A server-minted link cannot sign a browser in:
 * `exchangeCodeForSession` is PKCE, so it needs a `code_verifier` the browser
 * stored during its own `signInWithOtp`, and there is none. So the honest
 * position was that nobody could LOOK at a console table without being Rupash
 * at his own laptop — and "it should be fine" is how the sidebar spent weeks
 * eating half of a 390px screen.
 *
 * This renders the primitives against FIXTURES, at the shape that actually
 * hurts: People's seven columns. No database, no auth, no real names.
 *
 * ── IT IS OFF IN PRODUCTION, IN CODE, NOT BY CONVENTION ───────────────────
 *
 * `middleware.ts` matches `/`, `/admin/*`, `/api/brain/*` and `/api/admin/*`
 * and nothing else, so a route outside those is PUBLIC. That is fine for a page
 * with no real data and would not be fine if it ever grew any — so the guard is
 * the first statement here rather than a note asking the next person to
 * remember. A 404 in production, whatever the middleware does or does not
 * match.
 */
export const dynamic = "force-dynamic";

const PEOPLE = [
  { name: "A. Person", email: "a.person@verzdesign.com", role: "Maintenance", dept: "Maintenance", active: true, locked: false, caps: 7 },
  { name: "B. Colleague With A Long Name", email: "b.colleague@verzconsulting.com", role: "Project Manager", dept: "Delivery", active: true, locked: true, caps: 5 },
  { name: "C. Contractor", email: "c.contractor@expericia.com", role: "Suspended", dept: "—", active: false, locked: false, caps: 0 },
];

export default function TableHarness() {
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <div className="p-4">
      <PageHeader
        title="Table primitives"
        description="A dev-only harness so a console table can be looked at on a phone-sized viewport without production auth. Fixtures, never real people."
      />

      <p className="mb-3 text-xs text-muted-foreground">
        Seven columns, the shape roadmap 2.10.5.2 names as the one that still scrolls sideways.
        Resize to 375px: nothing should run off the side of the page, and the columns marked below
        as secondary should be gone rather than squeezed.
      </p>

      <TableWrap>
        <Table>
          <THead>
            <TR>
              <TH>Person</TH>
              <TH hideBelow="sm">Email</TH>
              <TH>Role</TH>
              <TH hideBelow="md">Department</TH>
              <TH>Status</TH>
              <TH hideBelow="lg">Locked</TH>
              <TH hideBelow="md">Capabilities</TH>
            </TR>
          </THead>
          <TBody>
            {PEOPLE.map((p) => (
              <TR key={p.email}>
                <TD className="font-medium">{p.name}</TD>
                <TD hideBelow="sm" className="text-muted-foreground">
                  {p.email}
                </TD>
                <TD>{p.role}</TD>
                <TD hideBelow="md" className="text-muted-foreground">
                  {p.dept}
                </TD>
                <TD>
                  <Badge tone={p.active ? "success" : "danger"}>{p.active ? "active" : "inactive"}</Badge>
                </TD>
                <TD hideBelow="lg" className="text-muted-foreground">
                  {p.locked ? "yes" : "no"}
                </TD>
                <TD hideBelow="md" className="tabular-nums text-muted-foreground">
                  {p.caps}
                </TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </TableWrap>
    </div>
  );
}
