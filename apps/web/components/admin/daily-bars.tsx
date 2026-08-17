import { cn } from "@/lib/ui";

/**
 * Questions per day. Roadmap §2.10.5.3.
 *
 * FORM: the data's job is magnitude over time across a small number of discrete
 * days, which is a bar chart. Not a line — a line implies a continuous quantity
 * sampled at points, and "how many questions arrived on Tuesday" is a count of
 * a thing that happened, not a reading of something that was always there.
 *
 * ONE SERIES, so there is no legend: the heading names it. Machine traffic is
 * deliberately NOT a second series here even though the data exists, because
 * the whole point of separating it on this screen is that it is not adoption,
 * and putting it in the same chart invites exactly the addition the Overview
 * spent a paragraph avoiding.
 *
 * Colour is the single brand hue, which re-steps itself in dark mode through
 * the token rather than being flipped. Bars are anchored to the baseline with
 * rounded tops and a 2px gap, and the only direct label is on the busiest day —
 * a number over every bar is the thing that makes a small chart unreadable.
 *
 * NO CHART LIBRARY. Fourteen rectangles do not justify a dependency, and this
 * stays a server component with no client JavaScript at all: hover text is a
 * native SVG <title>, and the same numbers are repeated in a screen-reader
 * table so the chart is never the only way to reach them.
 */
export function DailyBars({
  data,
  className,
}: {
  data: { day: string; label: string; value: number }[];
  className?: string;
}) {
  const max = Math.max(1, ...data.map((d) => d.value));
  const busiest = data.reduce((a, b) => (b.value > a.value ? b : a), data[0]);

  // A fixed viewBox scaled by CSS: the chart is 14 bars wide whatever the
  // container is, so the geometry can be computed once here instead of being
  // measured in the browser.
  const W = 100;
  const H = 34;
  const gap = 2;
  const barW = (W - gap * (data.length - 1)) / data.length;

  return (
    <div className={cn("w-full", className)}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="h-24 w-full"
        role="img"
        aria-label={`Questions per day for the last ${data.length} days. Busiest was ${busiest?.label} with ${busiest?.value}.`}
      >
        {data.map((d, i) => {
          // Minimum 0.6 so a day with one question is visibly different from a
          // day with none. A zero day must still read as zero, so it gets
          // nothing at all rather than a stub.
          const h = d.value === 0 ? 0 : Math.max(0.6, (d.value / max) * (H - 1));
          return (
            <g key={d.day}>
              {d.value > 0 && (
                <rect
                  x={i * (barW + gap)}
                  y={H - h}
                  width={barW}
                  height={h}
                  rx={0.9}
                  className={cn(
                    d.day === busiest?.day ? "fill-brand" : "fill-brand/55"
                  )}
                >
                  <title>{`${d.label}: ${d.value} question${d.value === 1 ? "" : "s"}`}</title>
                </rect>
              )}
              {d.value === 0 && (
                <rect
                  x={i * (barW + gap)}
                  y={H - 0.4}
                  width={barW}
                  height={0.4}
                  className="fill-border"
                >
                  <title>{`${d.label}: none`}</title>
                </rect>
              )}
            </g>
          );
        })}
      </svg>

      <div className="mt-1.5 flex justify-between text-[11px] text-muted-foreground">
        <span>{data[0]?.label}</span>
        <span className="tabular">
          busiest {busiest?.label}, <span className="text-foreground">{busiest?.value}</span>
        </span>
        <span>{data[data.length - 1]?.label}</span>
      </div>

      <table className="sr-only">
        <caption>Questions from people, per day</caption>
        <tbody>
          {data.map((d) => (
            <tr key={d.day}>
              <th scope="row">{d.label}</th>
              <td>{d.value}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
