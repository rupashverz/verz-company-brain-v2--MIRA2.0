/**
 * ONE SSE FRAME DECODER, FOR EVERY CHANNEL THAT CONSUMES `/api/brain/ask`.
 *
 * 16.A.4 gave the web chat a hand-rolled reader inside `app/chat.tsx`. 16.A.15
 * needs the identical reader inside the Lark webhook, and a second copy of "how
 * do you know where one event ends" is precisely the shape this repo keeps
 * paying for: one `readFixtureDates()` for two callers, one filter inside
 * `v_service_expiry` for the digest and the tool, one `searchable_name()` for
 * the column and the query. A transport parser looks too small to matter until
 * the two copies disagree — and the way they disagree here is that one channel
 * silently truncates an answer.
 *
 * THE ONE RULE IT EXISTS TO HOLD. Frames are separated by a BLANK LINE, never
 * by a single newline. A JSON payload delivered in two TCP segments splits on
 * `\n` into two halves that each fail to parse, and the answer loses whatever
 * was in that event. So anything after the last `\n\n` stays buffered until its
 * terminator arrives.
 *
 * DELIBERATELY NOT A FULL SSE IMPLEMENTATION. No `id:`, no `retry:`, no
 * reconnection — `/api/brain/ask` emits none of those, and a parser that
 * handled fields nobody sends would be untested code on a hot path. What it
 * does handle is exactly what that route produces.
 *
 * Data lines are concatenated after trimming rather than joined with `\n`.
 * That is what `app/chat.tsx` has always done, the route emits single-line
 * JSON, and matching the existing behaviour byte for byte is what makes this
 * extraction provably not a change to the web chat.
 *
 * Plain types, no imports, no path aliases, nothing non-erasable: raw Node
 * loads this file directly from `evals/lark-card-stream.mjs`, the same
 * arrangement as `lib/brain/eval-suite.ts`.
 */

export interface SseFrame {
  /** The `event:` name, or "message" when the frame did not carry one. */
  event: string;
  /** The concatenated `data:` payload. Empty frames are dropped, never returned. */
  data: string;
}

export class SseDecoder {
  private buffered = "";

  /**
   * Feed one decoded chunk. Returns every COMPLETE frame it now holds, in
   * order, and keeps the partial tail for the next call.
   */
  push(chunk: string): SseFrame[] {
    this.buffered += chunk;
    const out: SseFrame[] = [];
    for (;;) {
      const sep = this.buffered.indexOf("\n\n");
      if (sep < 0) break;
      const raw = this.buffered.slice(0, sep);
      this.buffered = this.buffered.slice(sep + 2);
      const frame = decodeFrame(raw);
      if (frame) out.push(frame);
    }
    return out;
  }

  /**
   * Whatever is still waiting for its terminator.
   *
   * Exposed so a caller can say something true about a stream that ENDED
   * mid-frame. Not parsed as a frame on close, deliberately: a half-arrived
   * event is not an event, and treating it as one is how a truncated answer
   * comes to read as a complete one.
   */
  get pending(): string {
    return this.buffered;
  }
}

function decodeFrame(raw: string): SseFrame | null {
  let event = "message";
  let data = "";
  for (const line of raw.split("\n")) {
    const clean = line.replace(/\r$/, "");
    if (clean.startsWith("event:")) event = clean.slice(6).trim();
    else if (clean.startsWith("data:")) data += clean.slice(5).trim();
  }
  return data ? { event, data } : null;
}
