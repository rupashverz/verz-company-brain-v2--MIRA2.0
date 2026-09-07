"use client";

import * as React from "react";
import { FormPicker, type ScanResult } from "@/components/site-health/form-picker";

/**
 * The three cases that decide whether this control works.
 *
 * Taken from the live scan on 2026-09-07 rather than invented: the two
 * homepage forms really do share a submit button and differ only by heading
 * and one field name, which is precisely the case where an id-only list gets
 * the wrong answer chosen confidently.
 */
const FIXTURES: Record<string, ScanResult> = {
  "https://seo.verzdesign.com/": {
    forms: [
      {
        index: 0,
        ref: "cf7:21580",
        refSource: "the Contact Form 7 form id",
        identified: true,
        fieldCount: 5,
        fields: ["fULLName", "your-email", "contact-number", "company", "message"],
        submitText: "Book a Free Consultation",
        nearestHeading: "Turn your website into your #1 salesperson.",
        isAutoChoice: true,
      },
      {
        index: 1,
        ref: "cf7:21590",
        refSource: "the Contact Form 7 form id",
        identified: true,
        fieldCount: 5,
        fields: ["fULLName", "your-email", "contact-number", "company", "howToHelp"],
        submitText: "Book a Free Consultation",
        nearestHeading: "Let's Grow Your Business Online.",
        isAutoChoice: false,
      },
    ],
  },
  "https://seo.verzdesign.com/contact-us/": {
    forms: [
      {
        index: 0,
        ref: "cf7:254",
        refSource: "the Contact Form 7 form id",
        identified: true,
        fieldCount: 6,
        fields: ["your-name", "your-email", "your-number", "your-message"],
        submitText: "Send Enquiry",
        nearestHeading: "Send an enquiry",
        isAutoChoice: true,
      },
      {
        index: 1,
        ref: "cf7:21580",
        refSource: "the Contact Form 7 form id",
        identified: true,
        fieldCount: 5,
        fields: ["fULLName", "your-email"],
        submitText: "Book a Free Consultation",
        nearestHeading: "Turn your website into your #1 salesperson.",
        isAutoChoice: false,
      },
      {
        index: 2,
        ref: "cf7:21590",
        refSource: "the Contact Form 7 form id",
        identified: true,
        fieldCount: 5,
        fields: ["fULLName", "your-email"],
        submitText: "Book a Free Consultation",
        nearestHeading: "Let's Grow Your Business Online.",
        isAutoChoice: false,
      },
    ],
  },
  "https://example.com/search-only": {
    forms: [
      {
        index: 0,
        ref: "action:/",
        refSource: "the form's action path (weak — most forms post to themselves)",
        identified: true,
        fieldCount: 1,
        fields: ["s"],
        submitText: null,
        nearestHeading: null,
        isAutoChoice: true,
      },
    ],
  },
  "https://example.com/blocked": {
    forms: [],
    blocked: true,
    error:
      "The page answered 200 with only 12046 bytes and no forms — this is probably a block or cached page rather than the real one. Try again in a few minutes.",
  },
};

export function FormPickerHarness() {
  const [refs, setRefs] = React.useState<Record<string, string>>({
    "https://seo.verzdesign.com/contact-us/": "cf7:9999",
  });
  const scan = async (url: string): Promise<ScanResult> => {
    await new Promise((r) => setTimeout(r, 350));
    return FIXTURES[url] ?? { forms: [] };
  };

  return (
    <div className="flex flex-col gap-4">
      {Object.keys(FIXTURES).map((url) => (
        <div key={url} className="flex flex-col gap-1.5 rounded-md border p-2">
          <p className="truncate font-mono text-xs text-muted-foreground">{url}</p>
          <FormPicker
            url={url}
            value={refs[url] ?? ""}
            onChange={(ref) => setRefs((r) => ({ ...r, [url]: ref }))}
            scan={scan}
          />
          <p className="text-xs text-muted-foreground">
            saved value: <code>{refs[url] ? refs[url] : "(automatic)"}</code>
          </p>
        </div>
      ))}
      <p className="text-xs text-muted-foreground">
        The third row starts with <code>cf7:9999</code> already saved — a choice made before a scan,
        which has to stay selectable or opening the dialog would silently reset it to automatic.
      </p>
    </div>
  );
}
