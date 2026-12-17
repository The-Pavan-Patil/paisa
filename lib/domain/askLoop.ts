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
