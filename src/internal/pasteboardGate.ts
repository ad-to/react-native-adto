/**
 * What the SDK may do with the pasteboard. Only a link that names a
 * click (`adto_click`) or a link (`adto_l`) is sent; a bare share link the
 * user copied is left alone. The pasteboard is cleared only after the server
 * credited the link, and only when its change counter still equals the value
 * seen when the link was read, so nothing copied since is ever wiped.
 *
 * The gate keeps no state: each read holds its own mark, so two reads in
 * flight (the first-launch read and the paste button, or two taps) never
 * clear against each other's. A read whose link was not credited just drops
 * its mark.
 */
const TAG_RE = /[?&](?:adto_click|adto_l)=[^&#\s]/;

export class PasteboardGate {
  constructor(
    private readonly changeCount: () => Promise<number | null>,
    private readonly clear: () => Promise<boolean>,
  ) {}

  /** Whether [url] carries `adto_click=` or `adto_l=` as a query parameter. */
  static carriesClickTag(url: string): boolean {
    return TAG_RE.test(url);
  }

  /** The mark of a read: the change counter right after a link was read from
   *  the pasteboard (null when unknown, which never clears). */
  async remember(): Promise<number | null> {
    try {
      return await this.changeCount();
    } catch {
      return null;
    }
  }

  /** After the server credited the link read at [mark]: clear the pasteboard
   *  when nobody copied anything since. True when it was cleared. */
  async clearIfUnchanged(mark: number | null): Promise<boolean> {
    if (mark == null) return false;
    try {
      const now = await this.changeCount();
      if (now == null || now !== mark) return false;
      return await this.clear();
    } catch {
      return false;
    }
  }
}
