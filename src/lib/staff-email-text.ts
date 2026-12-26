// Rules for free text that staff type into emails sent to customers in the
// company's name (payment requests, document delivery notes).

const OWN_DOMAIN = "companieshousecyprus.com";
const LINK = /(?:[a-z][a-z0-9+.-]*:\/\/|www\.)[^\s<>"']+|\b(?:[a-z0-9-]+\.)+(?:com|net|org|info|biz|io|co|cy|eu|uk|ru|me|ly|app|dev|link|xyz|top|site|online|shop)\b(?:\/[^\s<>"']*)?/gi;

function isOwnLink(link: string): boolean {
  const host = link
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
    .split(/[/?#:]/)[0]
    ?.toLowerCase() ?? "";
  return host === OWN_DOMAIN || host.endsWith(`.${OWN_DOMAIN}`);
}

/**
 * Cleans staff-written text before it goes into a customer email: removes
 * control characters and markup, and refuses links to any other website so
 * the message cannot point customers somewhere the company does not control.
 */
export function cleanStaffEmailText(
  input: string | null | undefined,
  options: { label: string; maxLength: number; multiline?: boolean },
): string {
  let text = (input ?? "").replace(/[<>]/g, "");
  // eslint-disable-next-line no-control-regex
  text = text.replace(options.multiline ? /[\u0000-\u0009\u000B-\u001F\u007F]/g : /[\u0000-\u001F\u007F]+/g, " ");
  text = text.trim().slice(0, options.maxLength);
  for (const link of text.match(LINK) ?? []) {
    if (!isOwnLink(link)) {
      throw new Error(`${options.label} can't include links to other websites. Remove "${link}" and try again.`);
    }
  }
  return text;
}
