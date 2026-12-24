/** A small picture at the start of a row or a field. */
export function Thumbnail({ url }: { url: string }) {
  return <img src={url} alt="" loading="lazy" className="size-5 shrink-0 rounded-sm object-contain" />;
}
