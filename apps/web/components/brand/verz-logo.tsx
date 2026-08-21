import Image from "next/image";
import logo from "@/assets/verz-logo.png";
import { cn } from "@/lib/ui";

/**
 * The Verz Design wordmark.
 *
 * WHY IT IS IMPORTED RATHER THAN LIVING IN `public/`. This app deliberately has
 * no `public/` directory — `middleware.ts` matches a list of path prefixes, so
 * anything under `public/` is served to anyone who guesses the URL, and the
 * roadmap route's header explains at length why that mattered for a document
 * naming clients. A logo is not sensitive and could safely have gone there, but
 * creating the directory for it would leave a loaded gun for the next person
 * who needs "just one static file". Importing the PNG gets it hashed into
 * `/_next/static/` with no directory to misuse.
 *
 * THE DARK-MODE PROBLEM, AND WHY THE BACKING PLATE IS THE HONEST FIX. The
 * wordmark is charcoal + orange on transparent. On a dark surface the charcoal
 * "V" and "verz" drop to almost no contrast while "design" stays bright, so the
 * logo reads as half a word. The usual CSS dodges are worse than the disease:
 * `invert()` turns the orange blue, and `brightness-0 invert` flattens the
 * whole mark to white and throws the brand colour away.
 *
 * So in dark mode it sits on a light plate, which keeps both brand colours
 * exactly as drawn. **If a light/reversed variant of the logo exists, use it
 * instead and delete the plate** — that is strictly better, and this is the
 * best available without one.
 */
export function VerzLogo({
  className,
  width = 132,
  priority = false,
}: {
  className?: string;
  width?: number;
  priority?: boolean;
}) {
  // The source is 200×40, so height follows from width rather than being a
  // second number that can drift out of ratio.
  const height = Math.round((width / 200) * 40);

  return (
    <span
      className={cn(
        "inline-flex items-center justify-center rounded-md",
        // Light theme: no plate, the mark sits directly on the page.
        // Dark theme: a light plate, sized by padding so the mark keeps its
        // own clear space rather than touching the edges.
        "dark:bg-white dark:px-2.5 dark:py-1.5",
        className
      )}
    >
      <Image
        src={logo}
        alt="Verz Design"
        width={width}
        height={height}
        priority={priority}
        // The PNG is already the right size; this stops Next from serving a
        // blurred placeholder for a 3KB asset.
        unoptimized
      />
    </span>
  );
}
