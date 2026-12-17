/** What `POST /api/import/batches/[batchId]/ask` answers after one round of questions. */
export type AskRound = {
  status: "ok" | "busy" | "unavailable" | "no_name" | "off";
  answered: number;
  /** Payees that are not asked about again while this sheet is open. */
  skip: string[];
  /** Payees without an answer, also those in `skip`. */
  left: number;
};

/** How the sorting by AI goes, as the review sheet shows it. */
export type AskProgress = { state: "working" | "done" | "stopped" | "no_name"; left: number };

const FIRST_WAIT_MS = 15_000;
const NEXT_WAIT_MS = 30_000;
/** After this many rounds in a row without an answer, the next opening of the sheet tries again. */
const MAX_FAILED = 3;

/**
 * Asks in rounds until every payee has an answer or cannot get one. Nothing is called any more once `signal`
 * aborts. The first `onProgress` comes after the first round. It says `stopped` with 0 left only when no round
 * got through, so nobody counted.
 */
export async function runAskLoop({
  ask,
  onAnswers,
  onProgress,
  wait,
  signal,
}: {
  ask: (skip: string[]) => Promise<AskRound>;
  onAnswers: () => Promise<void>;
  onProgress: (p: AskProgress) => void;
  wait: (ms: number) => Promise<void>;
  signal: AbortSignal;
}): Promise<void> {
  let skip: string[] = [];
  let left = 0;
  let failed = 0;

  while (!signal.aborted) {
    const round = await ask(skip).catch(() => null); // a lost connection
    if (signal.aborted) return;

    if (round?.answered) {
      await onAnswers().catch(() => {}); // the answers are stored, and the next reload shows them
      if (signal.aborted) return;
    }

    // A round with only bad answers is not a failure: those payees are not asked about again.
    const newlySkipped = round?.status === "ok" && round.skip.some((payee) => !skip.includes(payee));
    failed = round?.answered || newlySkipped ? 0 : failed + 1;
    if (round) ({ skip, left } = round);

    const state = round ? stateAfter(round) : "working";
    const giveUp = state === "working" && failed >= MAX_FAILED;
    // After a lost connection there is nothing new to say.
    if (round || giveUp) onProgress({ state: giveUp ? "stopped" : state, left });
    if (giveUp || state !== "working" || signal.aborted) return;

    if (failed || round?.status === "busy") await wait(failed > 1 ? NEXT_WAIT_MS : FIRST_WAIT_MS);
  }
}

function stateAfter({ status, skip, left }: AskRound): AskProgress["state"] {
  if (left === 0) return "done";
  if (status === "no_name") return "no_name";
  return status === "unavailable" || status === "off" || left <= skip.length ? "stopped" : "working";
}
