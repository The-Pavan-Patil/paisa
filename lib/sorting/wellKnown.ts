import { normalizeText } from "./payee";

export type KnownName = {
  /** As shown to the owner. */
  name: string;
  type: "expense" | "investment_debit";
  category: string | null;
  sure: boolean;
};

const EXPENSES: Record<string, string[]> = {
  Food: [
    "Swiggy", "Instamart", "Zomato", "Blinkit", "Zepto", "BigBasket", "Dominos", "McDonalds", "KFC", "Starbucks",
  ],
  Travel: ["Uber", "Ola", "Rapido", "IRCTC", "MakeMyTrip", "Goibibo", "redBus", "IndiGo", "ixigo", "FASTag"],
  Shopping: ["Amazon", "AmazonIN", "Flipkart", "Myntra", "AJIO", "Nykaa", "Meesho", "Decathlon", "IKEA"],
  Subscriptions: [
    "Netflix", "Spotify", "Hotstar", "JioHotstar", "YouTube", "Prime Video", "Apple.com/bill", "Google One", "OpenAI",
    "Cursor",
  ],
  Utilities: [
    "Airtel", "Jio", "Vodafone", "BSNL", "BESCOM", "MSEDCL", "Tata Power", "Adani Electricity", "BSES", "Indane",
    "Bharat Gas",
  ],
  Health: ["Apollo Pharmacy", "PharmEasy", "Tata 1mg", "Practo", "Netmeds"],
  Entertainment: ["BookMyShow", "PVR", "INOX"],
  "Credit card": ["CRED", "Credit card", "CC payment"],
  "Loan EMI": ["EMI", "Home loan", "Bajaj Finance", "HDFC Ltd"],
  Insurance: [
    "LIC", "HDFC Life", "SBI Life", "Max Life", "ICICI Prudential Life", "Star Health", "ACKO", "Go Digit", "Niva Bupa",
    "Policybazaar",
  ],
  Cash: ["ATM", "ATW", "NWD", "EAW"],
  "Bank charges": ["SMS charges", "Annual fee", "Debit card fee"],
};

/** The bank text does not say which holding the money went to, so the owner decides. */
const INVESTMENTS = [
  "Zerodha", "Groww", "Kuvera", "Upstox", "INDmoney", "Angel One", "Paytm Money", "Parag Parikh", "PPFAS", "Mutual fund",
  "Indian Clearing Corp", "NSE Clearing", "BSE Ltd", "ICICI Prudential", "FD booked", "FD through",
];

const NAMES: { match: string; known: KnownName }[] = [
  ...Object.entries(EXPENSES).flatMap(([category, names]) =>
    names.map((name): KnownName => ({ name, type: "expense", category, sure: true })),
  ),
  ...INVESTMENTS.map((name): KnownName => ({ name, type: "investment_debit", category: null, sure: false })),
]
  .map((known) => ({ match: ` ${normalizeText(known.name)} `, known }))
  .sort((a, b) => b.match.length - a.match.length);

/** The longest well-known name found as whole words in `Payee.searchText`. */
export function wellKnown(searchText: string): KnownName | null {
  const text = ` ${searchText} `;
  return NAMES.find((n) => text.includes(n.match))?.known ?? null;
}
