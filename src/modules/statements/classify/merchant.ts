/**
 * Pull a merchant or payee name out of a bank narration, and make the key
 * that learned rules are stored under.
 *
 *   UPI-SWIGGY-SWIGGY8@YBL-YESB0YBLUPI-4312...-PAYMENT   -> SWIGGY
 *   UPI/DR/412345678901/ZOMATO/YESB/zomato@hdfc/Order     -> ZOMATO
 *   NEFT CR-ICIC0000001-ACME TECHNOLOGIES PVT LTD-SALARY  -> ACME TECHNOLOGIES PVT LTD
 *   POS 416021XXXXXX1234 HP PETROL PUMP KORAMANGALA      -> HP PETROL PUMP KORAMANGALA
 */

const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/i;
const NOISE_TOKEN = /^(upi|neft|imps|rtgs|ach|nach|ecs|pos|dr|cr|p2a|p2m|p2p|mmt|inb|ib|mb|bil|billpay|onl|vps|ref|txn|payment|paid|to|from|by|transfer|trf|tpt|d|c|tp|ach d|ach c|neft cr|neft dr|rtgs cr|rtgs dr|imps cr|imps dr)$/i;

function isCodeLike(token: string): boolean {
  const t = token.trim();
  if (!t) return true;
  if (IFSC.test(t)) return true;
  if (/^[\dX*]{4,}$/i.test(t)) return true; // account numbers, masked cards, refs
  if (/^\d/.test(t) && /\d{4,}/.test(t)) return true;
  if (/@/.test(t)) return true; // VPA
  if (/^[A-Z0-9]{10,}$/.test(t) && /\d/.test(t)) return true; // UTR / ref
  return NOISE_TOKEN.test(t);
}

function tidy(name: string): string {
  return name
    .replace(/[^A-Za-z0-9&.' ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Best guess at the merchant or payee in a narration. Empty string when none. */
export function extractMerchant(description: string): string {
  const text = description.replace(/\s+/g, ' ').trim();
  if (!text) return '';

  // Payment-app statements: "Paid to CORNER SHOP UPI Transaction ID: ...".
  const app = text.match(/^(?:paid to|sent to|received from|money sent to|money received from)\s+(.+?)(?=\s+(?:UPI|Transaction|Txn|Paid by|Paid via|Bank|Ref)\b|$)/i);
  if (app) return tidy(app[1]);

  // Card payments: text after the masked card number.
  const pos = text.match(/^(?:POS|ECOM|VPS|PCD)\s*(?:[\dX*]{6,}\s*)?(.+)$/i);
  if (pos) return tidy(pos[1].replace(/\s+\d{2}[/-]\d{2}.*$/, ''));

  // Delimited narrations: UPI/..., NEFT-..., IMPS-...
  if (/^(UPI|NEFT|IMPS|RTGS|MMT|ACH|NACH|ECS|BIL|INB)\b/i.test(text) || /[-/]/.test(text)) {
    const parts = text.split(/[-/|:]+/).map((p) => p.trim()).filter(Boolean);
    for (const part of parts) {
      const words = part.split(' ').filter((w) => !isCodeLike(w));
      if (words.length === 0) continue;
      const candidate = words.join(' ');
      if (candidate.length < 2 || !/[A-Za-z]{2,}/.test(candidate)) continue;
      return tidy(candidate);
    }
  }

  return tidy(text.split(' ').filter((w) => !isCodeLike(w)).slice(0, 5).join(' '));
}

/**
 * Normalised key for remembering a user's choice: lower case, letters only,
 * first three words. "SWIGGY", "Swiggy Ltd" and "SWIGGY8" all become "swiggy".
 */
export function merchantKey(merchantOrDescription: string): string {
  const words = merchantOrDescription
    .toLowerCase()
    .replace(/[^a-z ]+/g, ' ')
    .split(' ')
    .filter((w) => w.length > 1 && !/^(pvt|private|ltd|limited|llp|inc|the|co|and|mr|mrs|ms|dr)$/.test(w));
  return words.slice(0, 3).join(' ');
}
