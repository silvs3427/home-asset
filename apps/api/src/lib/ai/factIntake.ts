import { resolveAiMode, type AiMode } from "./provider.js";

export type FactIntakeSuggested = {
  topic: string;
  value: string;
  location: string | null;
  notes: string | null;
};

/**
 * Format talk/text/photo into a home-fact draft. Mock path uses simple cues
 * (paint lid, floors, wifi). Live path is not wired on the local API demo —
 * phone cloud uses the edge function.
 */
export async function formatFactIntake(input: {
  sourceKind: "photo" | "notes";
  text: string | null;
  hint: string | null;
  filename: string | null;
}): Promise<{
  mode: AiMode;
  identificationLabel: string;
  confidence: number;
  suggestedFact: FactIntakeSuggested;
  missingFields: string[];
  privacy: {
    writes: false;
    confirmRequired: true;
    note: string;
  };
}> {
  const mode = resolveAiMode();
  const query = [input.hint, input.filename, input.text]
    .filter(Boolean)
    .join(" ")
    .trim();
  const lower = query.toLowerCase();

  let topic = "Home fact";
  let value = query.slice(0, 500) || "See attached";
  let location: string | null = null;
  const notes: string | null =
    input.sourceKind === "photo"
      ? "Drafted from photo — confirm before saving."
      : "Drafted from notes — confirm before saving.";

  const roomMatch = lower.match(
    /\b(living room|dining room|family room|master bedroom|bedroom|kitchen|bathroom|bath|hallway|foyer|basement|attic|garage|office|nursery|laundry)\b/,
  );
  if (roomMatch?.[1]) location = capitalizeWords(roomMatch[1]);

  if (/\bpaint\b/.test(lower) || /\bbenjamin moore\b|\bsherwin.?williams\b|\bbehr\b/.test(lower)) {
    topic = location ? `${location} paint` : "Paint";
    const color =
      query.match(
        /\b((?:benjamin moore|sherwin[- ]?williams|behr)\s+[A-Za-z0-9 .#-]+|[A-Z]{0,3}-?\d{1,4}[A-Za-z]?)\b/i,
      )?.[1] ??
      query.match(/\b(paint(?:\s+color)?(?:\s+is)?\s+)([^,.]+)/i)?.[2] ??
      null;
    value = color?.trim().slice(0, 500) || value;
  } else if (/\bfloor|refinish|hardwood|carpet|tile\b/.test(lower)) {
    topic = location ? `${location} floors` : "Floors";
    const when = query.match(
      /\b(20\d{2}|january|february|march|april|may|june|july|august|september|october|november|december)[^,.]{0,40}/i,
    )?.[0];
    value = when?.trim().slice(0, 500) || value;
  } else if (/\bwifi|wi-?fi|password|network\b/.test(lower)) {
    topic = "Wi-Fi";
    value = query.slice(0, 500) || value;
  } else if (query.length >= 3) {
    const first = query.split(/[.\n]/)[0]?.trim() ?? query;
    topic = first.slice(0, 80) || topic;
    value = query.slice(0, 500);
  }

  const missingFields: string[] = [];
  if (!value || value === "See attached") missingFields.push("value");
  if (!location && /\broom\b|\bpaint\b|\bfloor\b/.test(lower)) {
    missingFields.push("location");
  }

  return {
    mode,
    identificationLabel: topic,
    confidence: missingFields.length === 0 ? 0.7 : 0.4,
    suggestedFact: {
      topic: topic.slice(0, 80),
      value: value.slice(0, 500),
      location,
      notes,
    },
    missingFields,
    privacy: {
      writes: false,
      confirmRequired: true,
      note: "Draft only. Nothing is official until you confirm this home fact.",
    },
  };
}

function capitalizeWords(raw: string): string {
  return raw
    .split(/\s+/)
    .map((w) => {
      const first = w.charAt(0);
      return first ? first.toUpperCase() + w.slice(1) : w;
    })
    .join(" ");
}
