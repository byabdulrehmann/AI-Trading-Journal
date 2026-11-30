import "server-only";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

/**
 * Uploaded files (trade attachments, imported statements), kept out of the database. Production stores them in any
 * S3-compatible bucket (S3, Cloudflare R2, MinIO) named by S3_BUCKET; development keeps them in APP_STORAGE_DIR,
 * by default ~/.trading-journal-dev/storage (outside the project, so the dev server doesn't reload on every upload). Keys are generated names, never the user's file names.
 */

export type Area = "attachments" | "imports" | "voice";

interface Store {
  put(key: string, bytes: Uint8Array): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  remove(key: string): Promise<void>;
}

function disk(): Store {
  const root = process.env.APP_STORAGE_DIR || path.join(/*turbopackIgnore: true*/ homedir(), ".trading-journal-dev", "storage");
  const file = (key: string) => {
    const f = path.join(/*turbopackIgnore: true*/ root, key);
    mkdirSync(path.dirname(f), { recursive: true });
    return f;
  };
  return {
    put: async (key, bytes) => writeFileSync(file(key), bytes, { flag: "wx" }),
    get: async (key) => {
      try {
        return readFileSync(file(key));
      } catch {
        return null;
      }
    },
    remove: async (key) => {
      try {
        unlinkSync(file(key));
      } catch {
        // Already gone: the row was what the app read.
      }
    },
  };
}

async function bucket(name: string): Promise<Store> {
  const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = await import("@aws-sdk/client-s3");
  // Credentials and region come from the standard AWS_* variables; S3_ENDPOINT points it at R2 or MinIO.
  const s3 = new S3Client({ endpoint: process.env.S3_ENDPOINT || undefined, forcePathStyle: Boolean(process.env.S3_ENDPOINT), region: process.env.AWS_REGION || "auto" });
  return {
    put: async (key, bytes) => void (await s3.send(new PutObjectCommand({ Bucket: name, Key: key, Body: bytes, IfNoneMatch: "*" }))),
    get: async (key) => {
      try {
        const r = await s3.send(new GetObjectCommand({ Bucket: name, Key: key }));
        return r.Body ? Buffer.from(await r.Body.transformToByteArray()) : null;
      } catch (err) {
        if ((err as { name?: string }).name === "NoSuchKey") return null;
        throw err;
      }
    },
    remove: async (key) => void (await s3.send(new DeleteObjectCommand({ Bucket: name, Key: key }))),
  };
}

const g = globalThis as unknown as { __appStore?: Promise<Store> };
function open(): Promise<Store> {
  if (process.env.S3_BUCKET) return bucket(process.env.S3_BUCKET);
  if (process.env.NODE_ENV === "production" && !process.env.APP_STORAGE_DIR) throw new Error("S3_BUCKET is not set. Production stores uploads in a bucket.");
  return Promise.resolve(disk());
}
const store = () => (g.__appStore ??= open());

const key = (area: Area, name: string) => {
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name.startsWith(".")) throw new Error("Bad stored name.");
  return `${area}/${name}`;
};

export const putFile = async (area: Area, name: string, bytes: Uint8Array) => (await store()).put(key(area, name), bytes);
export const getFile = async (area: Area, name: string) => (await store()).get(key(area, name));

/** Never throws for a file already gone; a storage outage is logged and left for the next clean-up. */
export async function removeFiles(area: Area, names: string[]) {
  const s = await store();
  for (const name of names) await s.remove(key(area, name)).catch((err) => console.error("[storage] remove failed", area, err));
}
