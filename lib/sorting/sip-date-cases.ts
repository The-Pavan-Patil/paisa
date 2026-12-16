/** Which debit dates belong to a SIP day. `matchSips` and the SQL function `sip_fits` are both tested against it. */
export const SIP_DATE_CASES: { day: number; date: string; fits: boolean }[] = [
  { day: 5, date: "2026-12-03", fits: false },
  { day: 5, date: "2026-12-04", fits: true },
  { day: 5, date: "2026-12-05", fits: true },
  { day: 5, date: "2026-12-10", fits: true },
  { day: 5, date: "2026-12-11", fits: false },
  { day: 1, date: "2026-11-29", fits: false },
  { day: 1, date: "2026-11-30", fits: true }, // for 1 December
  { day: 1, date: "2026-12-31", fits: true }, // for 1 January
  { day: 28, date: "2026-12-03", fits: true }, // for 28 November
  { day: 28, date: "2026-12-04", fits: false },
  { day: 28, date: "2027-03-05", fits: true }, // for 28 February
  { day: 31, date: "2026-11-28", fits: false },
  { day: 31, date: "2026-11-29", fits: true }, // for 30 November, its last day
  { day: 31, date: "2026-12-02", fits: true },
  { day: 31, date: "2027-01-05", fits: true }, // for 31 December
  { day: 31, date: "2027-02-28", fits: true },
  { day: 31, date: "2027-03-05", fits: true }, // for 28 February
  { day: 31, date: "2027-03-06", fits: false },
  { day: 30, date: "2028-03-05", fits: true }, // for 29 February
  { day: 30, date: "2028-03-06", fits: false },
];
