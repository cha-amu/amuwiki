import type {
  PublicWikiDocumentFile,
  PublicWikiIndex,
  PublicWikiList,
  PublicWikiManifest,
  PublicWikiSearch,
} from "./wiki.ts";

/**
 * The file name of one document under docs/. An ID made of lowercase letters,
 * digits and hyphens is its own name; every other byte is written as ~hh, so the
 * name is safe in a URL path and on any file system and never collides.
 * The blog builds the same name to fetch a document (keep the two in step).
 */
export function documentFileName(id: string): string {
  let name = "";
  for (const byte of new TextEncoder().encode(id)) {
    const char = String.fromCharCode(byte);
    name += /[a-z0-9-]/.test(char)
      ? char
      : "~" + byte.toString(16).padStart(2, "0");
  }
  return name + ".json";
}

const LEAD_TARGET = 2000;
const LEAD_LIMIT = 8000;

/**
 * The opening of a body: everything up to the heading that follows its first
 * paragraph. The blog's list summary is the text of the paragraphs between the
 * first paragraph and the next heading, cut at 120 characters, so rendering this
 * opening gives the same summary as rendering the whole body. A long opening is
 * cut at a blank line once it is well past what a summary needs.
 */
export function leadOf(body: string): string {
  const kept: string[] = [];
  let paragraphSeen = false;
  let length = 0;
  let fence = "";
  for (const line of body.split("\n")) {
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1] ?? "";
    const inFence = fence !== "";
    if (!inFence && marker) fence = marker[0];
    else if (inFence && marker && marker[0] === fence) fence = "";
    const code = inFence || marker !== "";
    const blank = !line.trim();
    const heading = !code && /^ {0,3}#{1,6}(?:\s|$)/.test(line);
    if (heading && paragraphSeen) break;
    if (blank && !code && paragraphSeen && length >= LEAD_TARGET) break;
    if (length + line.length > LEAD_LIMIT) break;
    // A paragraph line is prose: not a heading, list item, quote, table row,
    // rule, HTML or code.
    if (
      !blank &&
      !code &&
      !heading &&
      !/^ {0,3}(?:[-*+]\s|\d+[.)]\s|>|\||<|(?:[-*_]\s*){3,}$)/.test(line) &&
      !/^(?: {4}|\t)/.test(line)
    )
      paragraphSeen = true;
    kept.push(line);
    length += line.length + 1;
  }
  return kept.join("\n").trim();
}

export interface SplitSnapshot {
  list: PublicWikiList;
  /** File name under docs/ → the file's content. */
  documents: Map<string, PublicWikiDocumentFile>;
  search: PublicWikiSearch;
  manifest: PublicWikiManifest;
}

/** Splits a validated snapshot. sha256 is the hex digest of the snapshot's bytes. */
export function splitSnapshot(
  index: PublicWikiIndex,
  sha256: string,
): SplitSnapshot {
  const documents = new Map<string, PublicWikiDocumentFile>();
  for (const doc of index.documents) {
    const name = documentFileName(doc.id);
    // 255 bytes is the usual limit for one path segment.
    if (name.length > 200 || documents.has(name))
      throw new Error("A document ID cannot be used as a file name.");
    documents.set(name, {
      version: 2,
      id: doc.id,
      body: doc.body,
      sources: doc.sources,
    });
  }
  return {
    list: {
      version: 2,
      generatedAt: index.generatedAt,
      documents: index.documents.map((doc) => ({
        id: doc.id,
        title: doc.title,
        kind: doc.kind,
        tags: doc.tags,
        links: doc.links,
        updated: doc.updated,
        lead: leadOf(doc.body),
      })),
      resources: index.resources,
    },
    documents,
    search: {
      version: 2,
      generatedAt: index.generatedAt,
      documents: index.documents.map((doc) => ({
        id: doc.id,
        body: doc.body,
        sources: doc.sources,
      })),
    },
    manifest: {
      version: 2,
      generatedAt: index.generatedAt,
      sha256,
      documents: index.documents.length,
      resources: index.resources.length,
    },
  };
}
