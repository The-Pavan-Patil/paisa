import { describe, expect, it } from "vitest";
import { payeeMode, type AiContext, type AnswerKind } from "./payeeMode";

const ON: AiContext = { on: true, answers: [] };
const OFF: AiContext = { on: false, answers: [] };
const payee = (over: Partial<Parameters<typeof payeeMode>[0]> = {}): Parameters<typeof payeeMode>[0] => ({
  direction: "debit", payeeKey: "A FRIEND", picked: null, ...over,
});

describe("payeeMode", () => {
  it.each([
    ["picked ask beats a well-known name", payee({ payeeKey: "SWIGGY LIMITED", picked: "ask" }), ON, "ask"],
    ["picked ask counts while AI is off", payee({ picked: "ask" }), OFF, "ask"],
    ["picked always beats not knowing", payee({ picked: "always" }), ON, "always"],
    ["money in", payee({ direction: "credit" }), ON, "always"],
    ["AI off", payee(), OFF, "always"],
    ["a well-known name", payee({ payeeKey: "SWIGGY LIMITED" }), ON, "always"],
    ["nothing known", payee(), ON, "ask"],
  ])("%s", (_name, p, ai, mode) => {
    expect(payeeMode(p, ai)).toBe(mode);
  });

  it.each<[AnswerKind, string]>([
    ["category", "always"],
    ["investment", "always"],
    ["own_transfer", "always"],
    ["cannot_tell", "ask"],
    ["removed", "ask"],
  ])("with the answer '%s' is %s", (kind, mode) => {
    const answers = [{ payeeKey: "SOMEONE ELSE", kind: "category" as const, category: "Food" }, { payeeKey: "A FRIEND", kind, category: null }];
    expect(payeeMode(payee(), { on: true, answers })).toBe(mode);
  });
});
