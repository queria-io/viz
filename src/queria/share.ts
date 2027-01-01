/** What queria.io/s opens: a document with one block that shows the result of the SQL as a table. */
export const sharePayload = (sql: string, datasets: readonly { alias: string; qualifiedName: string }[]) => ({
  version: 3,
  title: "Queria",
  layout: "flow",
  ...(datasets.length > 0 && { datasets }),
  // On its own lines, so that a comment at the end of the SQL does not take the closing parenthesis with it.
  data: { result: { type: "table", query: `SELECT * FROM (\n${sql.trim().replace(/(\s*;)+$/, "")}\n)` } },
  params: {},
  blocks: [{ id: "b1", type: "spec", spec: { input: "table", from: "result" } }],
});

/** Deflate the text and write it as URL-safe Base64, as queria.io/s reads it. */
const deflate64 = async (text: string): Promise<string> => {
  const deflated = new Blob([text]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  const bytes = new Uint8Array(await new Response(deflated).arrayBuffer());
  return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
};

/** The queria.io page that runs the SQL of the payload and shows the result. It needs no login. */
export const shareLink = async (payload: object, site = "https://queria.io"): Promise<string> => `${site}/s#${await deflate64(JSON.stringify(payload))}`;
