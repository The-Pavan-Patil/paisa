import { describe, expect, it, vi } from "vitest";
import { runAskLoop, type AskProgress, type AskRound } from "./askLoop";

const round = (over: Partial<AskRound> = {}): AskRound => ({ status: "ok", answered: 0, skip: [], left: 0, ...over });
const LOST = new Error("connection lost");

/** Runs the loop on these rounds. A thrown one is a lost connection. `on` can close the sheet at any call. */
async function run(rounds: (AskRound | Error)[], on: (call: string, close: () => void) => void = () => {}) {
  const sheet = new AbortController();
  const calls: string[] = [];
  const skips: string[][] = [];
  const waits: number[] = [];
  const progress: AskProgress[] = [];
  const called = (call: string) => {
    calls.push(call);
    on(call, () => sheet.abort());
  };
  await runAskLoop({
    ask: async (skip) => {
      const next = rounds[skips.length];
      if (!next) throw new Error("the loop asked once too often");
      skips.push(skip);
      called("ask");
      if (next instanceof Error) throw next;
      return next;
    },
    onAnswers: async () => called("answers"),
    onProgress: (p) => {
      progress.push(p);
      called("progress");
    },
    wait: async (ms) => {
      waits.push(ms);
      called("wait");
    },
    signal: sheet.signal,
  });
  return { calls, skips, waits, progress };
}

describe("runAskLoop", () => {
  it("asks until every payee has an answer, and shows the answers before it says so", async () => {
    const { calls, waits, progress } = await run([round({ answered: 3, left: 2 }), round({ answered: 2 })]);
    expect(calls).toEqual(["ask", "answers", "progress", "ask", "answers", "progress"]);
    expect(progress).toEqual([{ state: "working", left: 2 }, { state: "done", left: 0 }]);
    expect(waits).toEqual([]);
  });

  it("goes on after a busy round, and stops after three in a row", async () => {
    const busy = round({ status: "busy", left: 2 });
    const { waits, progress, calls } = await run([
      round({ status: "busy", left: 5 }), round({ answered: 3, left: 2 }), busy, busy, busy,
    ]);
    expect(waits).toEqual([15_000, 15_000, 30_000]);
    expect(progress.at(-1)).toEqual({ state: "stopped", left: 2 });
    expect(calls.filter((c) => c === "answers")).toHaveLength(1);
  });

  it("waits after a busy round that had answers too, and starts counting again", async () => {
    const some = round({ status: "busy", answered: 2, left: 4 });
    const none = round({ status: "busy", left: 4 });
    const { waits, calls } = await run([none, none, some, none, none, none]);
    expect(waits).toEqual([15_000, 30_000, 15_000, 15_000, 30_000]);
    expect(calls.filter((c) => c === "answers")).toHaveLength(1);
  });

  it("tries again after a lost connection, with the same payees left out", async () => {
    const { skips, waits, progress } = await run([
      round({ answered: 2, skip: ["P1"], left: 2 }), LOST, LOST, round({ answered: 1, skip: ["P1"], left: 1 }),
    ]);
    expect(skips).toEqual([[], ["P1"], ["P1"], ["P1"]]);
    expect(waits).toEqual([15_000, 30_000]);
    expect(progress).toEqual([{ state: "working", left: 2 }, { state: "stopped", left: 1 }]);
  });

  it("stops when the server is never reached", async () => {
    const { waits, progress } = await run([LOST, LOST, LOST]);
    expect(waits).toEqual([15_000, 30_000]);
    expect(progress).toEqual([{ state: "stopped", left: 0 }]);
  });

  it("does not ask again about a payee with a bad answer, and still finishes the others", async () => {
    const { skips, waits, progress } = await run([
      round({ answered: 2, skip: ["P1"], left: 2 }), round({ answered: 1, skip: ["P1"], left: 1 }),
    ]);
    expect(skips).toEqual([[], ["P1"]]);
    expect(waits).toEqual([]);
    expect(progress.at(-1)).toEqual({ state: "stopped", left: 1 });
  });

  // The answers are stored by then, and the reload after the next round shows them too.
  it("goes on when the sheet could not be reloaded", async () => {
    const onProgress = vi.fn();
    const rounds = [round({ answered: 3, left: 2 }), round({ answered: 2 })];
    await runAskLoop({
      ask: async () => rounds.shift()!,
      onAnswers: async () => {
        throw LOST;
      },
      onProgress,
      wait: vi.fn(),
      signal: new AbortController().signal,
    });
    expect(onProgress).toHaveBeenLastCalledWith({ state: "done", left: 0 });
  });

  it("goes on at once after a round with nothing but bad answers", async () => {
    const { calls, waits } = await run([
      round({ skip: ["P1", "P2", "P3"], left: 4 }), round({ answered: 1, skip: ["P1", "P2", "P3"], left: 3 }),
    ]);
    expect(waits).toEqual([]);
    expect(calls).toEqual(["ask", "progress", "ask", "answers", "progress"]);
  });

  it("counts a busy round as one without an answer, also when it had a bad one", async () => {
    const busy = (...skip: string[]) => round({ status: "busy", skip, left: 9 });
    const { waits, progress } = await run([busy("P1"), busy("P1", "P2"), busy("P1", "P2", "P3")]);
    expect(waits).toEqual([15_000, 30_000]);
    expect(progress.at(-1)).toEqual({ state: "stopped", left: 9 });
  });

  it("does not go on for ever when nothing changes", async () => {
    const same = round({ skip: ["P1"], left: 3 });
    const { waits, progress } = await run([same, same, same, same]);
    expect(waits).toEqual([15_000, 30_000]);
    expect(progress.at(-1)).toEqual({ state: "stopped", left: 3 });
  });

  it.each([
    ["unavailable", "stopped"],
    ["off", "stopped"],
    ["no_name", "no_name"],
  ] as const)("stops at once when the answer is '%s'", async (status, state) => {
    const { calls, progress } = await run([round({ status, left: 3 })]);
    expect(calls).toEqual(["ask", "progress"]);
    expect(progress).toEqual([{ state, left: 3 }]);
  });

  it("shows the answers of a round in which the service then went away", async () => {
    const { calls } = await run([round({ status: "unavailable", answered: 1, left: 3 })]);
    expect(calls).toEqual(["ask", "answers", "progress"]);
  });

  it.each(["ok", "unavailable", "no_name"] as const)("has nothing to say when nothing is left (%s)", async (status) => {
    expect((await run([round({ status })])).progress).toEqual([{ state: "done", left: 0 }]);
  });

  it("does nothing more once the sheet is closed", async () => {
    const sheet = new AbortController();
    let answer: (r: AskRound) => void = () => {};
    const ask = vi.fn(() => new Promise<AskRound>((resolve) => (answer = resolve)));
    const [onAnswers, onProgress, wait] = [vi.fn(), vi.fn(), vi.fn()];
    const running = runAskLoop({ ask, onAnswers, onProgress, wait, signal: sheet.signal });
    sheet.abort();
    answer(round({ answered: 3, left: 2 }));
    await running;
    expect(ask).toHaveBeenCalledTimes(1);
    for (const call of [onAnswers, onProgress, wait]) expect(call).not.toHaveBeenCalled();
  });

  // The rounds are the same each time. Whatever is running when the sheet closes is the last thing called.
  it.each(["ask", "answers", "progress", "wait"])("calls nothing after the sheet closes during '%s'", async (last) => {
    const rounds = [round({ status: "busy", answered: 1, left: 2 }), round({ answered: 2 })];
    const { calls } = await run(rounds, (call, close) => call === last && close());
    expect(calls.at(-1)).toBe(last);
    expect(calls.filter((c) => c === last)).toHaveLength(1);
  });

  it("asks nothing when the sheet is already closed", async () => {
    const ask = vi.fn();
    await runAskLoop({ ask, onAnswers: vi.fn(), onProgress: vi.fn(), wait: vi.fn(), signal: AbortSignal.abort() });
    expect(ask).not.toHaveBeenCalled();
  });
});
