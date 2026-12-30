import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import ts from "typescript";
import { Upload as RealUpload } from "tus-js-client";

const require = createRequire(import.meta.url);
const MiB = 1024 * 1024;
const maxBytes = 50 * 1024 * MiB;
const chunk = 6 * MiB;
const total = 2 * chunk + 1;
let offset = 0;
let uploadLength = 0;
let headRequests = 0;
let interrupted = false;
let metadata;
let uploadOptions;
const receivedTokens = new Set();
const server = createServer(async (req, res) => {
  res.setHeader("Tus-Resumable", "1.0.0");
  receivedTokens.add(req.headers.authorization);
  if (req.method === "HEAD") {
    headRequests++;
    res.setHeader("Upload-Offset", offset);
    res.setHeader("Upload-Length", uploadLength);
    res.writeHead(200).end();
    return;
  }
  let bytes = 0;
  for await (const part of req) bytes += part.length;
  if (req.method === "POST") {
    uploadLength = Number(req.headers["upload-length"]);
    metadata = Object.fromEntries(String(req.headers["upload-metadata"]).split(",").map(entry => {
      const [key, value] = entry.split(" ");
      return [key, Buffer.from(value || "", "base64").toString()];
    }));
    offset = bytes;
    res.setHeader("Location", "/upload/1");
    res.setHeader("Upload-Offset", offset);
    res.writeHead(201).end();
  } else if (req.method === "PATCH") {
    if (Number(req.headers["upload-offset"]) !== offset) {
      res.writeHead(409).end();
      return;
    }
    offset += bytes;
    if (!interrupted) {
      interrupted = true;
      req.socket.destroy(); // Server accepted the chunk, but its acknowledgement was lost.
    } else {
      res.setHeader("Upload-Offset", offset);
      res.writeHead(204).end();
    }
  } else {
    res.writeHead(400).end();
  }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
try {
  const localEndpoint = "http://127.0.0.1:" + server.address().port + "/upload";
  const code = ts.transpileModule(readFileSync(new URL("../lib/storage.ts", import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  }).outputText;
  const mod = { exports: {} };
  const load = name => {
    if (name === "./env") return { getSupabasePublicConfig: () => ({ ok: true, url: "https://example.supabase.co", anonKey: "test-key" }) };
    if (name === "tus-js-client") return { Upload: function(file, options) {
      uploadOptions = options;
      if (file.size === maxBytes) return { start: () => options.onSuccess() };
      return new RealUpload(Buffer.alloc(file.size), { ...options, endpoint: localEndpoint, retryDelays: [0, 10, 20] });
    } };
    return require(name);
  };
  new Function("require", "module", "exports", code)(load, mod, mod.exports);
  const { uploadFile, MAX_UPLOAD_BYTES } = mod.exports;
  assert.equal(MAX_UPLOAD_BYTES, maxBytes);
  let standard = 0;
  const user = "test-user";
  const session = { user: { id: user }, access_token: "test-token" };
  let sessionReads = 0;
  const client = {
    auth: { getSession: async () => ({ data: { session: { ...session, access_token: ++sessionReads >= 3 ? "rotated-token" : "test-token" } }, error: null }) },
    storage: { from: bucket => ({ upload: async (path, file, options) => {
      assert.equal(bucket, "crack-files");
      assert.equal(options.upsert, false);
      standard++;
      return { error: null };
    } }) }
  };
  const file = size => ({ size, type: "application/pdf" });
  globalThis.window = {};
  await assert.rejects(uploadFile(client, user, "files", file(maxBytes + 1), "pdf"), /50 GB/);
  assert.equal(standard, 0);
  await uploadFile(client, user, "files", file(chunk), "pdf");
  assert.equal(standard, 1);
  const path = await uploadFile(client, user, "files", file(total), "pdf");
  assert.equal(offset, total);
  assert.equal(uploadLength, total);
  assert.equal(metadata.objectName, path);
  assert.equal(metadata.bucketName, "crack-files");
  assert.equal(metadata.contentType, "application/pdf");
  assert.equal(uploadOptions.endpoint, "https://example.storage.supabase.co/storage/v1/upload/resumable");
  assert.equal(uploadOptions.headers.authorization, "Bearer test-token");
  assert.equal(uploadOptions.chunkSize, chunk);
  assert.ok(receivedTokens.has("Bearer rotated-token"), "Long uploads must use the current JWT");
  assert.ok(interrupted && headRequests > 0, "The client resumed using HEAD after a lost response");
  assert.match(path, /^test-user\/files\/[0-9a-f-]+\.pdf$/);
  await uploadFile(client, user, "files", file(maxBytes), "pdf");
  assert.equal(standard, 1);
  await assert.rejects(uploadFile(client, "other-user", "files", file(total), "pdf"), /No autenticado/);
  delete globalThis.window;
  await uploadFile(client, user, "files", file(total), "pdf");
  assert.equal(standard, 2);
  console.log("PASS: 50 GiB boundary (simulated), standard upload, TUS chunking, lost acknowledgement recovery, renewed JWT, object path, auth and server route.");
} finally {
  delete globalThis.window;
  await new Promise(resolve => server.close(resolve));
}
