import { z } from "zod";
import type { OutgoingFacts } from "@/lib/ai/outgoing";

const ENDPOINT = "https://openrouter.ai/api/v1/decisions";
const DEFAULT_MODEL = "perplexity/pplx-decider-v1.3:free";
const TIMEOUT_MS = 25_000;
const INSTRUCTIONS =
  "One payee in a salaried person's Indian bank statement. Pick what the payment was for. Use only the facts given. If they do not show it, pick 'Cannot tell' instead of guessing.";

const apiKey = () => process.env.OPENROUTER_API_KEY?.trim() ?? "";

/** Whether the server has a key. Without one nothing is sent. */
export const aiReady = (): boolean => apiKey() !== "";
export const aiModel = (): string => process.env.OPENROUTER_MODEL?.trim() || DEFAULT_MODEL;

export type Decision =
  | { status: "answered"; choice: string; confidence: number }
  /** "busy" can work a little later, "unavailable" cannot. */
  | { status: "bad_answer" | "busy" | "unavailable" };

const replySchema = z.object({
  answers: z.object({
    kind: z.object({
      type: z.literal("choice"),
      choice: z.string(),
      confidence: z.number().optional(),
      probabilities: z.record(z.number()).optional(),
    }),
  }),
});

/**
 * Asks the model what one payee was paid for. `criteria` maps each answer it can give to what it means. Only
 * providers that keep no data and do not train on it may answer. Nothing sent or received is logged.
 */
export async function decide(p: { facts: OutgoingFacts; criteria: Record<string, string> }): Promise<Decision> {
  if (!aiReady()) return { status: "unavailable" };

  let text: string;
  try {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey()}` },
      body: JSON.stringify({
        model: aiModel(),
        state: p.facts,
        provider: { zdr: true, data_collection: "deny" },
        questions: { kind: { type: "choice", instructions: INSTRUCTIONS, criteria: p.criteria } },
      }),
    });
    if (res.status === 429 || res.status === 408 || res.status >= 500) return { status: "busy" };
    if (!res.ok) return { status: "unavailable" };
    text = await res.text();
  } catch {
    return { status: "busy" };
  }

  const reply = replySchema.safeParse(parseJson(text));
  if (!reply.success) return { status: "bad_answer" };
  const { choice, confidence, probabilities } = reply.data.answers.kind;
  if (!Object.hasOwn(p.criteria, choice)) return { status: "bad_answer" };
  return { status: "answered", choice, confidence: Math.min(1, Math.max(0, confidence ?? probabilities?.[choice] ?? 0)) };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
