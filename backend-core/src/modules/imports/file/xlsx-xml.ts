import { isUtf8 } from 'node:buffer';
import { unreadableXlsx } from './bank-file.errors.js';

/*
 * The XML of an xlsx, read strictly before hucre reads it. The parser of hucre
 * 1.4.0 accepts what is not XML and goes on from there, and reads a tag again
 * from its start at every 64 KiB, so that one of 10 MB takes 10 seconds. What
 * is not plain XML in UTF-8 is refused here, so that both read the same.
 *
 * The text is that of the bytes, one character each (latin1): every mark of
 * XML is one byte in UTF-8, and no byte of another character is like them.
 */

/** What a part has, in its order. The names are without their prefix. */
export interface XmlHandler {
  /** @param path the names of the elements around it, from the root. */
  onOpen(name: string, attributes: string, path: readonly string[]): void;
  onText(text: string, path: readonly string[]): void;
  onClose(name: string): void;
}

/** The longest tag, comment or CDATA: a format on scattered cells names them all in one tag. */
const MAX_MARKUP_LENGTH = 512 * 1024;

/**
 * A name, with the prefix that a program can give it: `x:` in `<x:row>`. The
 * format has only names in ASCII, and hucre drops a space of Unicode at the
 * end of a closing tag.
 */
const NAME = String.raw`(?:[\w.\-]+:)?[\w.\-]+`;

/** The spaces of XML, which are fewer than those of `\s`. */
const SPACE = String.raw`[ \t\r\n]`;

const ATTRIBUTE = `${SPACE}+(${NAME})${SPACE}*=${SPACE}*(?:"([^"<]*)"|'([^'<]*)')`;
const ATTRIBUTES = new RegExp(ATTRIBUTE, 'g');

/** What stands between `<` and `>` in a tag that opens an element, or is empty. */
const OPENING = new RegExp(
  `^(${NAME})((?:${ATTRIBUTE.replaceAll(/\((?!\?)/g, '(?:')})*)${SPACE}*(/?)$`,
);
const CLOSING = new RegExp(`^/(${NAME})${SPACE}*$`);

/**
 * Reads a part from its start to its end, or refuses the file. A text outside
 * the root, as the mark of the encoding is, says nothing.
 */
export function readXml(content: Buffer, handler: XmlHandler): void {
  if (!isUtf8(content)) throw unreadableXlsx();
  const xml = content.toString('latin1');
  const tags: string[] = [];
  const path: string[] = [];
  let hasRoot = false;
  let at = 0;

  /** What stands between two marks; goes on after the second one. */
  const upTo = (mark: string, start: string): string => {
    const from = at + start.length;
    const end = xml.indexOf(mark, from);
    if (end === -1 || end - at > MAX_MARKUP_LENGTH) throw unreadableXlsx();
    at = end + mark.length;
    return xml.slice(from, end);
  };
  const close = (tag: string): void => {
    if (tags.pop() !== tag) throw unreadableXlsx();
    handler.onClose(path.pop() ?? '');
  };

  while (at < xml.length) {
    if (xml[at] !== '<') {
      const next = xml.indexOf('<', at);
      const end = next === -1 ? xml.length : next;
      handler.onText(xml.slice(at, end), path);
      at = end;
    } else if (xml.startsWith('<!--', at)) {
      upTo('-->', '<!--');
    } else if (xml.startsWith('<![CDATA[', at)) {
      handler.onText(upTo(']]>', '<![CDATA['), path);
    } else if (xml.startsWith('<?', at)) {
      upTo('?>', '<?');
    } else {
      const end = endOfTag(xml, at);
      const tag = xml.slice(at + 1, end);
      at = end + 1;
      const closing = CLOSING.exec(tag);
      if (closing) {
        close(closing[1]);
        continue;
      }
      const opening = OPENING.exec(tag);
      if (!opening || (hasRoot && tags.length === 0)) throw unreadableXlsx();
      const [, name, attributes, isEmpty] = opening;
      const localName = name.slice(name.indexOf(':') + 1);
      hasRoot = true;
      handler.onOpen(localName, attributes, path);
      tags.push(name);
      path.push(localName);
      if (isEmpty) close(name);
    }
  }
  if (!hasRoot || tags.length > 0) throw unreadableXlsx();
}

/** Where a tag ends: a `>` inside an attribute is text. */
function endOfTag(xml: string, start: number): number {
  const last = Math.min(xml.length, start + MAX_MARKUP_LENGTH);
  let quote = '';
  for (let i = start + 1; i < last; i += 1) {
    const character = xml[i];
    if (quote !== '') {
      if (character === quote) quote = '';
    } else if (character === '>') {
      return i;
    } else if (character === '"' || character === "'") {
      quote = character;
    }
  }
  throw unreadableXlsx();
}

/** The attributes of a tag, as written; two with one name are not XML. */
export function attributesOf(attributes: string): ReadonlyMap<string, string> {
  const values = new Map<string, string>();
  for (const [, name, double, single] of attributes.matchAll(ATTRIBUTES)) {
    if (values.has(name)) throw unreadableXlsx();
    values.set(name, double ?? single);
  }
  return values;
}
