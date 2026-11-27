// `npm run models`: downloads the AI Coach's local embedding model into models/ once.
// Jarvis loads it offline from there; without it, retrieval falls back to keyword search.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const REPO = "Xenova/all-MiniLM-L6-v2";
// The checksums pin the exact files that were reviewed, so a changed upload is refused.
const FILES = {
  "config.json": "7135149f7cffa1a573466c6e4d8423ed73b62fd2332c575bf738a0d033f70df7",
  "tokenizer.json": "da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0",
  "tokenizer_config.json": "9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3",
  "onnx/model_quantized.onnx": "afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1",
};

const dir = path.join(process.cwd(), "models", REPO);
const sha = (buf) => createHash("sha256").update(buf).digest("hex");

for (const [file, want] of Object.entries(FILES)) {
  const dest = path.join(dir, file);
  if (existsSync(dest) && sha(readFileSync(dest)) === want) {
    console.log(`ok       ${file}`);
    continue;
  }
  const res = await fetch(`https://huggingface.co/${REPO}/resolve/main/${file}`);
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (sha(buf) !== want) throw new Error(`${file}: checksum ${sha(buf)} doesn't match the pinned one, so it wasn't saved.`);
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest, buf);
  console.log(`fetched  ${file} (${(buf.length / 1e6).toFixed(1)} MB)`);
}
