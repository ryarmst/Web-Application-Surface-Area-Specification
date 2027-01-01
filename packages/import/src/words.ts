// Finds words in paths that name a thing, such as the project in /projects/shop/issues. One path does not show
// it, but its siblings do: /projects/shop and /projects/vault have the same pages below them.
import { inferPathTemplate, safeDecode } from "@wasms/core";

/** Names of actions and views. Any collection has them, so they neither name a thing nor show that two words are alike. */
const GENERIC = new Set(
  "new edit create add update delete destroy remove show view list index search filter find export import copy clone preview print history archive bulk count stats status upload download sort move enable disable activate deactivate".split(" "),
);
/** Words that stand for a thing without being its name. The server treats them on their own. */
const ALIAS = new Set("me self my mine own current all any default latest recent public shared".split(" "));
const VERSION = /^v\d+([._-]\w+)*$/i;
/** Plural words that mostly hold sections rather than things. */
const SECTIONS = /^(settings|preferences|options|docs|tools)$/i;

/** The words that are values, by the path before them, in which every parameter is `{}`. */
export type PathWords = Map<string, Set<string>>;

const PARAMETER = /^\{[^{}]+\}$/;
/** A path or template as segments, in which each parameter and each value that looks like an id is `{}`. */
function segmentsOf(path: string): string[] {
  return inferPathTemplate(path)
    .template.replace(/(.)\/$/, "$1")
    .split("/")
    .map((s) => (PARAMETER.test(s) ? "{}" : safeDecode(s)));
}

/** Whether a segment is neither a parameter nor a value that looks like an id. */
export const isWord = (segment: string) => !!segment && !PARAMETER.test(segment) && segmentsOf(segment)[0] !== "{}";

/** Members whose value names the thing that they are in. */
const ID_MEMBER = /^(_?id|uuid|guid|slug|sku|handle|identifier|.*(_id|Id|ID))$/;
/** What the thing is that such a member names, when it says so: `order` in `orderId`. */
const kindOf = (member: string) => /^(.+?)_?(?:_id|Id|ID)$/.exec(member)?.[1];
/** Members that hold the things an answer is about without saying what they are. */
const WRAPPER = /^(data|items?|results?|rows|records|entries|list|hits|docs|values|content|edges|nodes?|payload|response|attributes|_embedded|_source)$/i;
/** A word for a kind of thing, the same for one and for many: `order-items.json`, `orderItem`. */
const kind = (word: string) => word.replace(/\.\w+$/, "").replace(/[^\p{L}\p{N}]/gu, "").toLowerCase().replace(/ies$/, "y").replace(/(?<![su])s$/, "").replace(/e$/, "");

/** What the answers of an application call by an id. */
export interface NamedThings {
  /** Such values, by the kind of thing that they name. */
  ids: Map<string, Set<string>>;
  /** Paths whose own answer is a thing with the last segment as its id. */
  own: Set<string>;
}

/** Collects the ids in a JSON answer, each with what it is the id of. `path` is that of the request. */
export function collectIds(value: unknown, path: string, into: NamedThings): void {
  const segments = segmentsOf(path);
  const [before = "", last = ""] = segments.slice(-2);
  const data = (value as { data?: unknown } | null)?.data;
  const own = [value, data].some((thing) => {
    if (!last || !thing || typeof thing !== "object" || Array.isArray(thing)) return false;
    // `requestId` is not the id of a report. `tenantId` is that of /t/acme.
    return Object.entries(thing).some(([key, x]) => x === last && ID_MEMBER.test(key) && (!kindOf(key) || kind(kindOf(key)!).startsWith(kind(before))));
  });
  if (own) into.own.add(path);

  // The collection that the answer is about, and whether it is about one thing in it.
  let at = segments.length - 1;
  let one = own;
  if (own) at--;
  for (; at > 0 && (segments[at] === "{}" || GENERIC.has(segments[at]!.toLowerCase()) || ALIAS.has(segments[at]!.toLowerCase())); at--) one ||= !GENERIC.has(segments[at]!.toLowerCase());
  const collection = segments[at] ?? "";
  const add = (name: string, id: string) => name && kind(name) && (into.ids.get(kind(name)) ?? into.ids.set(kind(name), new Set()).get(kind(name))!).add(id);
  /** `names` are the members around the value. `direct` says that it is one of the things that the path names, not something within one. */
  const visit = (v: unknown, depth: number, names: string[], direct: boolean, inList: boolean): void => {
    if (depth > 8 || !v || typeof v !== "object") return;
    if (Array.isArray(v)) return v.slice(0, 200).forEach((x) => visit(x, depth + 1, names, direct && !one, true));
    const named = Object.keys(v).some((key) => ID_MEMBER.test(key) && !kindOf(key));
    for (const [key, x] of Object.entries(v)) {
      if (typeof x === "string" && x && x.length <= 100 && ID_MEMBER.test(key)) {
        const of = kindOf(key);
        if (of) add(of, x);
        if (of && (named || !inList)) continue;
        for (const name of names) add(name, x);
        if (direct) add(collection, x);
      } else {
        const wrapper = WRAPPER.test(key);
        visit(x, depth + 1, wrapper ? [...names, key] : [key], direct && !named && (wrapper || (!inList && !one)), inList);
      }
    }
  };
  visit(value, 0, [], true, false);
}

/** The words of a path that are values, as [index of the segment, word]. */
export function wordsIn(path: string, words: PathWords): Array<[number, string]> {
  const segments = segmentsOf(path);
  const found: Array<[number, string]> = [];
  for (let i = 1; i < segments.length; i++) {
    const word = segments[i]!;
    if (word === "{}" || !words.get(segments.slice(0, i).join("/"))?.has(word)) continue;
    found.push([i, word]);
    segments[i] = "{}";
  }
  return found;
}

/** The path before a segment, as `PathWords` has it. */
export function prefixOf(path: string, index: number, words: PathWords): string {
  const segments = segmentsOf(path);
  for (const [i] of wordsIn(path, words)) segments[i] = "{}";
  return segments.slice(0, index).join("/");
}

/**
 * The words that are values, from every path of a Target Scope. Two words after the same segment are alike when they
 * have at least three specific names below them in common (five when that segment is no plural), and at least half of
 * those of the word that has fewer. Once there are such words, another joins them when half of the names below it are
 * below them too. A word is a value as well when the answer to its own path has it as its id, as `/t/acme` that answers
 * `{"id": "acme"}`, or when it follows a plural and some answer has it as the id of such a thing, as `/members/u_marco`
 * when `/members` lists `{"id": "u_marco"}`. `known` are the words that an earlier import found.
 */
export function findPathWords(paths: Iterable<string>, known: PathWords = new Map(), named: NamedThings = { ids: new Map(), own: new Set() }): PathWords {
  const unique = [...new Set(paths)];
  const all = unique.map(segmentsOf);
  const own = unique.map((p) => named.own.has(p));
  const found: PathWords = new Map();
  const depth = Math.max(0, ...all.map((s) => s.length));
  for (let i = 2; i < depth; i++) {
    const siblings = new Map<string, Map<string, Set<string>>>();
    const ids = new Map<string, Set<string>>();
    for (const [n, s] of all.entries()) {
      const [before, word, next] = [s[i - 1], s[i], s[i + 1]];
      if (!word || !before || before === "{}" || VERSION.test(before)) continue;
      if (GENERIC.has(word.toLowerCase()) || ALIAS.has(word.toLowerCase()) || VERSION.test(word)) continue;
      const prefix = s.slice(0, i).join("/");
      const group = siblings.get(prefix) ?? siblings.set(prefix, new Map()).get(prefix)!;
      if ((own[n] && i === s.length - 1) || (isPlural(before) && named.ids.get(kind(before))?.has(word))) (ids.get(prefix) ?? ids.set(prefix, new Set()).get(prefix)!).add(word);
      const below = group.get(word) ?? group.set(word, new Set()).get(word)!;
      const name = next && next !== "{}" ? next.replace(/\.\w+$/, "").toLowerCase() : "";
      if (name && !GENERIC.has(name)) below.add(name);
    }
    for (const [prefix, group] of siblings) {
      let words = group.size > 1 || known.has(prefix) ? alike(prefix, group, known.get(prefix)) : undefined;
      if (ids.has(prefix)) words = alike(prefix, group, new Set([...(words ?? []), ...ids.get(prefix)!]));
      if (!words) continue;
      found.set(prefix, words);
      for (const s of all) if (s.length > i && words.has(s[i]!) && s.slice(0, i).join("/") === prefix) s[i] = "{}";
    }
  }
  return found;
}

const isPlural = (word: string) => /s$/i.test(word) && !/(ss|us)$/i.test(word) && !SECTIONS.test(word);

function alike(prefix: string, group: Map<string, Set<string>>, known: Set<string> | undefined): Set<string> | undefined {
  const parent = prefix.slice(prefix.lastIndexOf("/") + 1);
  const least = isPlural(parent) ? 3 : 5;
  const common = (a: Set<string>, b: Set<string>) => [...a].filter((x) => b.has(x)).length;
  // The largest set of words that are alike, directly or through another.
  let best = new Set(known);
  if (!best.size) {
    const left = new Set(group.keys());
    for (const start of group.keys()) {
      if (!left.delete(start)) continue;
      const set = new Set([start]);
      for (const a of set)
        for (const b of left) {
          const [x, y] = [group.get(a)!, group.get(b)!];
          const n = common(x, y);
          if (n >= least && n >= Math.min(x.size, y.size) / 2) {
            set.add(b);
            left.delete(b);
          }
        }
      if (set.size > 1 && set.size > best.size) best = set;
    }
  }
  if (!best.size) return undefined;
  // The pages of the known words are below the parameter by now.
  const below = new Set([...best, ...(known?.size ? ["{}"] : [])].flatMap((w) => [...(group.get(w) ?? [])]));
  for (const [word, names] of group) if (word !== "{}" && names.size && common(names, below) >= names.size / 2) best.add(word);
  best.delete("{}");
  return best.size ? best : undefined;
}
