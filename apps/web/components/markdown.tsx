import { cells, tableStartsAt, isSeparator, heading } from "@/lib/ui/markdown-blocks";

/**
 * The subset of markdown MIRA emits, rendered for the web chat.
 *
 * ── WHY IT IS A SUBSET AND NOT A LIBRARY ────────────────────────────────────
 *
 * The system prompt constrains what the model produces, so this only has to
 * handle what actually arrives. Pulling in a markdown library to render five
 * constructs would be more dependency than the problem deserves — and a general
 * renderer would happily display things the prompt forbids, which quietly turns
 * "the model must not emit tables" into "the model may emit tables on the web",
 * a decision nobody made.
 *
 * ── WHY TABLES AND HEADINGS EXIST HERE NOW (15.2.3) ─────────────────────────
 *
 * Formatting is about to become channel-owned. The Lark rule — no tables, no
 * headings — is a fact about LARK, and it currently sits in the prompt both
 * channels share, so the web is constrained by a limitation it does not have.
 *
 * The order matters and the item is explicit about it: **the renderer gains the
 * support first**, then the rule moves into per-channel config, and only then
 * is the web channel allowed to emit tables. Doing it the other way round means
 * telling the model it may produce something the page cannot display — a wall
 * of pipe characters, which is exactly the Lark failure this all exists to
 * avoid, reproduced on the surface that was supposed to be fixed.
 *
 * So on the day this lands nothing changes: the model is still told not to emit
 * tables. This is the renderer being ready before the permission arrives.
 */

/** One inline pass: `**bold**`. Everything else is text. */
function inline(text: string, keyBase: string) {
  return text.split(/(\*\*[^*]+\*\*)/g).map((p, j) =>
    p.startsWith("**") && p.endsWith("**") ? (
      <strong key={`${keyBase}-${j}`}>{p.slice(2, -2)}</strong>
    ) : (
      p
    )
  );
}



export function Markdown({ text }: { text: string }) {
  const lines = text.split("\n");
  const out: React.ReactNode[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // ── TABLE ────────────────────────────────────────────────────────────────
    // A header row followed by a separator. Both are required: a single piped
    // line is prose.
    if (tableStartsAt(lines, i)) {
      const header = cells(line);
      const rows: string[][] = [];
      let j = i + 2;
      while (j < lines.length && lines[j].includes("|") && !isSeparator(lines[j])) {
        rows.push(cells(lines[j]));
        j++;
      }

      out.push(
        // Scrolls in its own box. A wide table must never make the whole chat
        // scroll sideways — the message column is narrow and a renewals table
        // with six columns is ordinary.
        <div key={`t-${i}`} style={{ overflowX: "auto", margin: "6px 0" }}>
          <table style={{ borderCollapse: "collapse", fontSize: 13, minWidth: "100%" }}>
            <thead>
              <tr>
                {header.map((h, k) => (
                  <th
                    key={k}
                    style={{
                      textAlign: "left",
                      padding: "4px 10px 4px 0",
                      borderBottom: "1px solid var(--border, #e5e5e5)",
                      fontWeight: 600,
                      whiteSpace: "nowrap",
                    }}
                  >
                    {inline(h, `th-${i}-${k}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {r.map((c, ci) => (
                    <td
                      key={ci}
                      style={{
                        padding: "4px 10px 4px 0",
                        borderBottom: "1px solid var(--border, #f0f0f0)",
                        verticalAlign: "top",
                        // Figures line up when they are tabular. A renewals
                        // table is mostly dates and money.
                        fontVariantNumeric: "tabular-nums",
                      }}
                    >
                      {inline(c, `td-${i}-${ri}-${ci}`)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      i = j - 1;
      continue;
    }

    // ── HEADING ──────────────────────────────────────────────────────────────
    const h = heading(line);
    if (h) {
      const level = h.level;
      out.push(
        <div
          key={`h-${i}`}
          style={{
            fontWeight: 600,
            fontSize: level === 1 ? 16 : level === 2 ? 15 : 14,
            margin: "10px 0 2px",
          }}
        >
          {inline(h.text, `h-${i}`)}
        </div>
      );
      continue;
    }

    // ── HORIZONTAL RULE, AND EVERYTHING AFTER IT IS THE FOOTER ───────────────
    //
    // Rupash, 2026-08-29: *"can you make this in italic and small font with ---
    // on top ... so that we know that this is not the part of the real output
    // but just a sources."*
    //
    // Two things were wrong before this. The rule was rendered as three literal
    // dashes, because nothing here handled it — and the disclaimer has been
    // emitting one since it shipped. And the sources block was styled exactly
    // like the answer, so the machinery looked like part of the reply.
    //
    // STYLED HERE RATHER THAN MARKED UP IN THE TEXT, deliberately. This
    // renderer supports `**bold**` and nothing else, and Lark's `post` fallback
    // renders no markdown at all, so italic markers in the answer would reach
    // real colleagues as literal asterisks — the exact trap `disclaimer.ts`
    // documents. Lark gets the same effect from a card `note` element. Each
    // surface styles what it can; the text stays clean.
    if (/^\s*---+\s*$/.test(line)) {
      const footer = lines.slice(i + 1).filter((l) => l.trim());
      out.push(
        <hr
          key={`hr-${i}`}
          style={{ border: 0, borderTop: "1px solid var(--border, #e5e5e5)", margin: "12px 0 8px" }}
        />
      );
      if (footer.length) {
        out.push(
          <div
            key={`foot-${i}`}
            style={{ fontSize: 11, fontStyle: "italic", opacity: 0.62, lineHeight: 1.5 }}
          >
            {footer.map((l, k) => (
              <div key={`fl-${i}-${k}`} style={{ margin: "2px 0" }}>
                {inline(l, `fl-${i}-${k}`)}
              </div>
            ))}
          </div>
        );
      }
      // Everything below the rule has been consumed. Breaking rather than
      // continuing is what makes "the footer is one block" true — otherwise the
      // loop would render each of those lines a second time as prose.
      break;
    }

    // ── BLANK ────────────────────────────────────────────────────────────────
    if (!line.trim()) {
      out.push(<div key={`b-${i}`} style={{ height: 8 }} />);
      continue;
    }

    // ── BULLET or PLAIN ──────────────────────────────────────────────────────
    const bullet = /^\s*[-•*]\s+/.test(line);
    const content = bullet ? line.replace(/^\s*[-•*]\s+/, "") : line;
    out.push(
      <div key={`l-${i}`} style={bullet ? { paddingLeft: 16, textIndent: -10 } : undefined}>
        {bullet ? "• " : ""}
        {inline(content, `l-${i}`)}
      </div>
    );
  }

  return <>{out}</>;
}
