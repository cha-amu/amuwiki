import { describe, expect, it } from "vitest";
import fixture from "./fixtures/public-wiki.json";
import { documentFileName, leadOf, splitSnapshot } from "../src/domain/split";
import {
  InvalidIndexError,
  validateIndex,
  validateList,
} from "../src/domain/validation";
import { buildGraph } from "../src/domain/graph";

const index = validateIndex(structuredClone(fixture));
const sha = "a".repeat(64);

describe("splitting the published snapshot", () => {
  it("keeps every document in the list, without bodies or sources", () => {
    const { list } = splitSnapshot(index, sha);
    expect(list.version).toBe(2);
    expect(list.generatedAt).toBe(index.generatedAt);
    expect(list.documents.map((doc) => doc.id)).toEqual(
      index.documents.map((doc) => doc.id),
    );
    for (const doc of list.documents) {
      expect(Object.keys(doc).sort()).toEqual(
        ["id", "kind", "lead", "links", "tags", "title", "updated"].sort(),
      );
    }
    expect(list.resources).toEqual(index.resources);
    // The list passes the same contract the map and the blog enforce.
    expect(
      validateList(JSON.parse(JSON.stringify(list))).documents,
    ).toHaveLength(index.documents.length);
  });
  it("draws the same map from the list as from the snapshot", () => {
    const { list } = splitSnapshot(index, sha);
    expect(buildGraph(list)).toEqual(buildGraph(index));
  });
  it("writes one file per document holding its body and sources", () => {
    const { documents } = splitSnapshot(index, sha);
    expect(documents.size).toBe(index.documents.length);
    for (const doc of index.documents) {
      expect(documents.get(documentFileName(doc.id))).toEqual({
        version: 2,
        id: doc.id,
        body: doc.body,
        sources: doc.sources,
      });
    }
  });
  it("gathers every body and source for search and records the snapshot it came from", () => {
    const { search, manifest } = splitSnapshot(index, sha);
    expect(search.documents).toEqual(
      index.documents.map((doc) => ({
        id: doc.id,
        body: doc.body,
        sources: doc.sources,
      })),
    );
    expect(manifest).toEqual({
      version: 2,
      generatedAt: index.generatedAt,
      sha256: sha,
      documents: index.documents.length,
      resources: index.resources.length,
    });
  });
  it("refuses a list with a body, a wrong version or a broken reference", () => {
    const list = () =>
      JSON.parse(JSON.stringify(splitSnapshot(index, sha).list));
    const withBody = list();
    withBody.documents[0].body = "private";
    expect(() => validateList(withBody)).toThrow(InvalidIndexError);
    expect(() => validateList({ ...list(), version: 1 })).toThrow(
      InvalidIndexError,
    );
    expect(() => validateIndex(list())).toThrow(InvalidIndexError);
    const dangling = list();
    dangling.documents[0].links = [{ target: "missing", type: "related" }];
    expect(() => validateList(dangling)).toThrow(InvalidIndexError);
  });
});

describe("document file names", () => {
  it("uses a plain ID as it is and escapes every other byte", () => {
    expect(documentFileName("physics-tunneling")).toBe(
      "physics-tunneling.json",
    );
    expect(documentFileName("a/b")).toBe("a~2fb.json");
    expect(documentFileName("..")).toBe("~2e~2e.json");
    expect(documentFileName("A~b")).toBe("~41~7eb.json");
    expect(documentFileName("한")).toBe("~ed~95~9c.json");
  });
  it("never gives two IDs the same name", () => {
    const ids = ["a", "A", "a~", "~61", "a/b", "a~2fb", "읽기/기록?#%한글"];
    expect(new Set(ids.map(documentFileName)).size).toBe(ids.length);
  });
});

describe("the opening kept in the list", () => {
  it("ends at the heading after the first paragraph", () => {
    expect(leadOf("첫 문단.\n\n둘째 문단.\n\n## 원인\n\n뒤")).toBe(
      "첫 문단.\n\n둘째 문단.",
    );
    expect(leadOf("# 제목\n\n첫 문단.\n\n## 다음\n\n뒤")).toBe(
      "# 제목\n\n첫 문단.",
    );
  });
  it("does not stop at a heading before any paragraph, or at one inside code", () => {
    expect(leadOf("- 목록\n\n## 소제목\n\n문단.\n\n## 끝\n\n뒤")).toBe(
      "- 목록\n\n## 소제목\n\n문단.",
    );
    const fenced = "```\n# 주석\n```\n\n문단.";
    expect(leadOf(fenced + "\n\n## 다음\n\n뒤")).toBe(fenced);
  });
  it("cuts a long opening at a blank line", () => {
    const paragraph = "가".repeat(900);
    const lead = leadOf(
      Array.from({ length: 10 }, () => paragraph).join("\n\n"),
    );
    expect(lead.split("\n\n")).toHaveLength(3);
  });
});
