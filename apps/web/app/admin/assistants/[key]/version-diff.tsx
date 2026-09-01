"use client";

import { useMemo, useState } from "react";
import { Select } from "@/components/ui/table";
import { Panel } from "@/components/ui/panel";

/**
 * 2.4.1.5 — diff two prompt versions.
 *
 * The versions list already shows WHEN each was saved, by whom, and how it
 * scored. What it cannot show is the thing anyone actually asks when an answer
 * changes character: **what is different between these two.**
 *
 * ── A LINE DIFF, NOT A WORD DIFF, AND NOT A LIBRARY ───────────────────────
 *
 * The prompts are ~7,000 characters of rules, one per line. Changes to them
 * are almost always whole lines added, removed or rewritten — "never calculate
 * how many days until a date" arrived as one line. A word-level diff of two
 * long prose blocks produces a speckled mess that is harder to read than the
 * two texts side by side, and pulling in a diff library to produce it would be
 * a dependency for a worse result.
 *
 * The algorithm is the plainest correct one: longest common subsequence over
 * lines. At a few hundred lines the quadratic table costs nothing measurable,
 * and it renders on the client so it costs the server nothing at all.
 */
type Version = {
  id: string;
  changed_at: string;
  label: string;
  system_prompt: string | null;
};

/** LCS table over lines, then walked back into add/remove/keep operations. */
function diffLines(a: string[], b: string[]) {
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const out: Array<{ kind: "keep" | "add" | "remove"; text: string }> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: "keep", text: a[i] });
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      out.push({ kind: "remove", text: a[i++] });
    } else {
      out.push({ kind: "add", text: b[j++] });
    }
  }
  while (i < n) out.push({ kind: "remove", text: a[i++] });
  while (j < m) out.push({ kind: "add", text: b[j++] });
  return out;
}

export function VersionDiff({ versions }: { versions: Version[] }) {
  // Newest against the one before it: the comparison somebody wants nine times
  // in ten, available without choosing anything.
  const [leftId, setLeftId] = useState(versions[1]?.id ?? versions[0]?.id ?? "");
  const [rightId, setRightId] = useState(versions[0]?.id ?? "");

  const left = versions.find((v) => v.id === leftId);
  const right = versions.find((v) => v.id === rightId);

  const ops = useMemo(() => {
    if (!left || !right) return [];
    return diffLines((left.system_prompt ?? "").split("\n"), (right.system_prompt ?? "").split("\n"));
  }, [left, right]);

  const added = ops.filter((o) => o.kind === "add").length;
  const removed = ops.filter((o) => o.kind === "remove").length;

  // UNCHANGED LINES ARE COLLAPSED, because a 7,000-character prompt with a
  // three-line change renders as 200 identical lines and three interesting
  // ones, and the interesting ones are then the hard part to find. Three lines
  // of context either side is enough to know WHERE a change landed.
  const CONTEXT = 3;
  const keep = ops.map((o) => o.kind === "keep");
  const show = ops.map((_, idx) => {
    for (let d = -CONTEXT; d <= CONTEXT; d++) {
      const k = idx + d;
      if (k >= 0 && k < ops.length && !keep[k]) return true;
    }
    return false;
  });

  if (versions.length < 2) {
    return (
      <Panel title="Compare versions">
        <p className="p-3 text-sm text-muted-foreground">
          Only one version is on file, so there is nothing to compare it with yet.
        </p>
      </Panel>
    );
  }

  return (
    <Panel
      title="Compare versions"
      description="What changed between two saved prompts. Unchanged lines are collapsed — a three-line edit inside seven thousand characters is otherwise the hardest thing on the page to find."
    >
      <div className="flex flex-col gap-3 p-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Select value={leftId} onChange={(e) => setLeftId(e.target.value)} aria-label="Older version" className="max-w-xs">
            {versions.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label}
              </option>
            ))}
          </Select>
          <span className="text-muted-foreground">→</span>
          <Select value={rightId} onChange={(e) => setRightId(e.target.value)} aria-label="Newer version" className="max-w-xs">
            {versions.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label}
              </option>
            ))}
          </Select>
          <span className="ml-2 tabular-nums text-muted-foreground">
            <span className="text-success">+{added}</span> <span className="text-destructive">−{removed}</span>
          </span>
        </div>

        {added === 0 && removed === 0 ? (
          <p className="text-sm text-muted-foreground">
            These two prompts are identical. That is a real answer — a version can be saved with only
            its introduction or its note changed.
          </p>
        ) : (
          <div className="max-h-[28rem] overflow-auto rounded-md border bg-muted/30 p-2 font-mono text-[11.5px] leading-relaxed">
            {ops.map((o, idx) =>
              show[idx] ? (
                <div
                  key={idx}
                  className={
                    o.kind === "add"
                      ? "whitespace-pre-wrap bg-success-muted/60 text-success"
                      : o.kind === "remove"
                        ? "whitespace-pre-wrap bg-destructive/10 text-destructive"
                        : "whitespace-pre-wrap text-muted-foreground"
                  }
                >
                  {o.kind === "add" ? "+ " : o.kind === "remove" ? "− " : "  "}
                  {o.text || " "}
                </div>
              ) : idx > 0 && show[idx - 1] ? (
                <div key={idx} className="select-none py-1 text-center text-muted-foreground/50">
                  ···
                </div>
              ) : null
            )}
          </div>
        )}
      </div>
    </Panel>
  );
}
