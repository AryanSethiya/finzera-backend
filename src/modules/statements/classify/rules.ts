/**
 * Built-in keyword rules for common Indian merchants and bank narrations.
 * A rule names a default category; it only applies when the workspace still
 * has a category with that name. Rules are checked in order, first match wins,
 * so more specific rules come first (Swiggy Instamart before Swiggy).
 */

export interface KeywordRule {
  pattern: RegExp;
  category: string;
  /** The rule only fits this direction of money. */
  type?: 'income' | 'expense';
}

export const KEYWORD_RULES: KeywordRule[] = [
  // Income
  { pattern: /\b(salary|sal cr|payroll|sal for|salary credit)\b/i, category: 'Salary', type: 'income' },
  { pattern: /\b(upwork|fiverr|freelanc\w*|toptal|payoneer)\b/i, category: 'Freelance', type: 'income' },
  { pattern: /\b(int\.?\s?pd|interest (paid|credit)|int cr|sb interest|dividend|div cr)\b|^int\.pd/i, category: 'Investment Income', type: 'income' },

  // Groceries before restaurants: "Swiggy Instamart" is groceries.
  { pattern: /\b(instamart|swiggyim|bigbasket|blinkit|grofers|zepto|dmart|avenue supermarts|jiomart|reliance (fresh|smart|retail)|more retail|spencers?|nature'?s basket|ratnadeep|star bazaar|supermarket|kirana|grocery)\b/i, category: 'Groceries', type: 'expense' },
  { pattern: /\b(chai|chaayos|chai point|tea ?post|tea|snacks?|bakery|haldiram)\b/i, category: 'Tea & Snacks', type: 'expense' },
  { pattern: /\b(swiggy|zomato|eatsure|domino'?s|dominos|mcdonald'?s|kfc|pizza hut|burger king|subway|starbucks|cafe coffee day|ccd|barbeque nation|restaurant|dhaba|biryani|eatery|cafe|food court)\b/i, category: 'Restaurants', type: 'expense' },

  // Transport
  { pattern: /\b(petrol|diesel|fuel|hpcl|bpcl|iocl|indian oil|bharat petroleum|hindustan petroleum|shell india|hp pay|filling station)\b/i, category: 'Fuel', type: 'expense' },
  { pattern: /\b(uber|ola ?cabs|olacabs|ola money|rapido|meru|blusmart|namma yatri|bluesmart)\b/i, category: 'Cabs & Rides', type: 'expense' },
  { pattern: /\b(metro|bmtc|best bus|dtc|ksrtc|msrtc|tsrtc|apsrtc|fastag|toll)\b/i, category: 'Public Transport', type: 'expense' },
  { pattern: /\b(irctc|makemytrip|goibibo|cleartrip|yatra|ixigo|redbus|indigo|interglobe|air india|vistara|akasa|spicejet|oyo|airbnb|booking\.com|agoda)\b/i, category: 'Travel', type: 'expense' },

  // Bills
  { pattern: /\b(electricity|bescom|msedcl|tneb|tata power|adani (electricity|energy)|torrent power|bses|cesc|water (bill|board)|gas bill|indane|hp gas|bharat gas|piped gas|igl|mgl|broadband|act fibernet|airtel|jio|vodafone|vi prepaid|bsnl|tata ?play|dth|recharge|postpaid|prepaid)\b/i, category: 'Utilities', type: 'expense' },
  { pattern: /\b(rent|house rent|nobroker|landlord|apartments? rent|maintenance charges)\b/i, category: 'Rent', type: 'expense' },

  // Health
  { pattern: /\b(pharmacy|pharma|chemist|apollo pharmacy|medplus|1mg|tata 1mg|pharmeasy|netmeds|wellness forever)\b/i, category: 'Pharmacy', type: 'expense' },
  { pattern: /\b(hospital|clinic|diagnostic|pathlab|lal path|thyrocare|practo|dental|doctor|medical)\b/i, category: 'Health & Medical', type: 'expense' },

  // Shopping & fun
  { pattern: /\b(steam ?games|steampowered|playstation|xbox|epic games|nintendo|dream11|mpl|winzo|google play games)\b/i, category: 'Gaming', type: 'expense' },
  { pattern: /\b(netflix|hotstar|disney|prime video|spotify|bookmyshow|bms|pvr|inox|cinepolis|youtube premium|sonyliv|zee5|jiocinema|apple media)\b/i, category: 'Entertainment', type: 'expense' },
  { pattern: /\b(amazon|amzn|flipkart|myntra|ajio|meesho|nykaa|tata ?cliq|decathlon|croma|reliance digital|ikea|lenskart|snapdeal|firstcry)\b/i, category: 'Shopping', type: 'expense' },

  // Investing
  { pattern: /\b(zerodha|groww|upstox|angel ?one|angel broking|nse clearing|bse ltd|icici securities|hdfc securities|kotak securities|mutual fund|indmoney|kuvera|coin by zerodha|sip|smallcase|paytm money)\b/i, category: 'Stocks & Trading', type: 'expense' },

  // Cash and own-account moves
  { pattern: /^(atw|atm|nwd|cash wdl|cash withdrawal)\b|\b(atm wdl|atm withdrawal|cash withdrawal|self transfer|own account|to self)\b/i, category: 'Transfers' },
  { pattern: /\b(credit card (payment|bill)|cc payment|card bill payment|cred club|cred\b)/i, category: 'Transfers', type: 'expense' },

  // People
  { pattern: /\b(splitwise|split|dinner split|settle ?up)\b/i, category: 'Friends & Splits' },
  { pattern: /\b(gift|birthday|wedding|shagun)\b/i, category: 'Gifts', type: 'expense' },
];

export interface RuleMatch {
  category: string;
  /** True when the rule's direction matches the row's direction (or the rule has none). */
  typeMatches: boolean;
}

export function matchKeywordRule(text: string, type: 'income' | 'expense'): RuleMatch | null {
  for (const rule of KEYWORD_RULES) {
    if (rule.pattern.test(text)) {
      return { category: rule.category, typeMatches: !rule.type || rule.type === type };
    }
  }
  return null;
}
