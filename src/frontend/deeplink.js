/** Source-page deep links into Palimpsest Reader.
 *  Palimpsest registers the readest:// scheme and its reader honors ?cfi= and
 *  ?ids= query params. Until a page→CFI helper lands in the reader, the most
 *  honest link opens the book and carries the hpub page explicitly; the UI
 *  flags that exact-page opening needs a reader update. */

export function sourceLink(bookHash, anchor) {
  const page = typeof anchor === "number" ? anchor : anchor?.page;
  if (!bookHash || typeof bookHash !== "string") throw new Error("sourceLink requires a bookHash");
  if (!Number.isInteger(page) || page < 1) throw new Error("sourceLink requires a page anchor");
  return `readest://book/${encodeURIComponent(bookHash)}?page=${page}`;
}

/** Anchor → opening CFI placeholder. Kept separate so a future reader-side
 *  page→CFI function replaces exactly one spot. */
export function pageCfiPlaceholder(page) {
  return `/palimpsest/page/${page}`;
}
