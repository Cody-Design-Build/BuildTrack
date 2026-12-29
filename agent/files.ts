import type { IncomingMessage } from "node:http";
import { fromGateway } from "./gate.ts";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";

export class FileError extends Error {}
const maxBytes = 12 * 1024 * 1024;
const digest = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

function parse(item: unknown, remaining: number) {
  if (
    !item ||
    typeof item !== "object" ||
    !("name" in item) ||
    !("data" in item)
  )
    throw new FileError("Choose a photo or a PDF.");
  const { name, data } = item;
  if (
    typeof name !== "string" ||
    name.length > 180 ||
    /[\\/\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(name) ||
    !/^.+\.(?:jpe?g|heic|heif|png|pdf)$/i.test(name)
  )
    throw new FileError(
      "Choose a JPEG, PNG, HEIC or PDF with a valid file name.",
    );
  if (typeof data !== "string" || !data)
    throw new FileError("Empty attachment.");
  if (data.length > 4 * Math.ceil(remaining / 3))
    throw new FileError("Attachments must total 12 MiB or less.");
  const bytes = Buffer.from(data, "base64");
  if (bytes.length > remaining || bytes.toString("base64") !== data)
    throw new FileError("Invalid or oversized attachment.");
  const format = /\.pdf$/i.test(name)
    ? "pdf"
    : /\.png$/i.test(name)
      ? "png"
      : /\.hei[cf]$/i.test(name)
        ? "heic"
        : "jpeg";
  const valid =
    format === "pdf"
      ? bytes.toString("latin1", 0, 5) === "%PDF-"
      : format === "heic"
        ? /^ftyp(?:heic|heix|hevc|hevx|mif1|msf1)$/.test(
            bytes.toString("latin1", 4, 12),
          )
        : format === "png"
          ? bytes.toString("hex", 0, 8) === "89504e470d0a1a0a"
          : bytes.toString("hex", 0, 3) === "ffd8ff";
  if (!valid)
    throw new FileError("The file contents do not match its extension.");
  const page = "page" in item ? item.page : format === "pdf" ? 1 : undefined;
  if (
    format === "pdf"
      ? typeof page !== "number" ||
        !Number.isInteger(page) ||
        page < 1 ||
        page > 9999
      : page !== undefined
  )
    throw new FileError("Choose a PDF page from 1 through 9999.");
  return {
    name,
    bytes,
    format,
    page: typeof page === "number" ? page : undefined,
  };
}

// Decode only from stdin with no home, network, app data, or inherited credentials.
function render({
  bytes,
  format,
  page,
}: ReturnType<typeof parse>): Promise<Buffer> {
  const ubuntu = process.env.BUILDTRACK_UBUNTU === "1";
  const command = page
    ? [
        "/usr/bin/pdftoppm",
        "-f",
        String(page),
        "-l",
        String(page),
        "-singlefile",
        "-scale-to",
        "2048",
        "-jpeg",
        "-jpegopt",
        "quality=90",
        "-",
      ]
    : [
        ubuntu ? "/usr/bin/convert-im6.q16" : "/usr/bin/magick",
        "-limit",
        "thread",
        "2",
        "-limit",
        "memory",
        "512MiB",
        "-limit",
        "map",
        "0",
        "-limit",
        "disk",
        "0",
        format + ":-[0]",
        "-auto-orient",
        "-thumbnail",
        "2048x2048>",
        "-strip",
        "-quality",
        "88",
        "jpeg:-",
      ];
  return new Promise((resolve, reject) => {
    const child = execFile(
      "/usr/bin/prlimit",
      [
        "--as=1073741824",
        "--cpu=8",
        "--nofile=128",
        "--",
        ubuntu ? "/opt/buildtrack-agent/bin/bwrap" : "/usr/bin/bwrap",
        "--unshare-all",
        "--die-with-parent",
        "--new-session",
        "--clearenv",
        "--ro-bind",
        "/usr/bin",
        "/usr/bin",
        "--ro-bind",
        "/usr/lib",
        "/usr/lib",
        "--ro-bind",
        "/usr/share",
        "/usr/share",
        "--ro-bind",
        "/etc/fonts",
        "/etc/fonts",
        "--symlink",
        "usr/lib",
        "/lib",
        ...(ubuntu
          ? [
              "--ro-bind",
              "/usr/lib64",
              "/usr/lib64",
              "--ro-bind",
              "/etc/ImageMagick-6",
              "/etc/ImageMagick-6",
            ]
          : []),
        "--symlink",
        ubuntu ? "usr/lib64" : "usr/lib",
        "/lib64",
        "--tmpfs",
        "/tmp",
        "--dev",
        "/dev",
        "--",
        ...command,
      ],
      {
        env: {},
        encoding: "buffer",
        timeout: 12000,
        killSignal: "SIGKILL",
        maxBuffer: 6 * 1024 * 1024,
      },
      (error, output) => {
        if (error || output.toString("hex", 0, 3) !== "ffd8ff")
          reject(
            new FileError(
              page
                ? "Could not render this PDF page. Check the page number and use an unlocked PDF."
                : "Could not read this photo. Try a smaller JPEG or PNG.",
            ),
          );
        else resolve(output);
      },
    );
    child.stdin?.on("error", () => {
      /* Early decoder exit closes stdin. execFile reports the failure. */
    });
    child.stdin?.end(bytes);
  });
}

async function save(dir: string, id: string, bytes: Buffer) {
  const path = join(dir, "files");
  await mkdir(path, { recursive: true, mode: 0o700 });
  if (!(await lstat(path)).isDirectory())
    throw new FileError("Invalid attachment directory.");
  const tmp = join(path, randomUUID());
  const file = await open(tmp, "wx", 0o600);
  try {
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(tmp, join(path, id));
  } finally {
    await rm(tmp, { force: true });
  }
}

// Ubuntu disallows a nested user namespace inside the employee sandbox.
// The supervisor starts an independent decoder on the original submitted bytes.
export async function renderUpload(body: Buffer, index: number) {
  if (active >= 2)
    throw new FileError("More attachments are processing. Try again shortly.");
  const files: unknown = JSON.parse(body.toString()).files;
  if (!Array.isArray(files) || files.length > 3)
    throw new FileError("Invalid attachments.");
  active++;
  try {
    return await render(parse(files[index], maxBytes));
  } finally {
    active--;
  }
}

let active = 0;
export async function prepareFiles(
  dir: string,
  input: unknown,
  workerRequest?: IncomingMessage,
) {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 3)
    throw new FileError("Choose up to three attachments.");
  if (!input.length) return [];
  if (active >= 2)
    throw new FileError("More attachments are processing. Try again shortly.");
  active++;
  try {
    let remaining = maxBytes;
    const files = input.map((item) => {
      const file = parse(item, remaining);
      remaining -= file.bytes.length;
      return file;
    });
    const results = [];
    for (const [index, file] of files.entries()) {
      const image = workerRequest
        ? await fromGateway(workerRequest, "render/" + index).catch(() => {
            throw new FileError(
              "Could not render this attachment. Check the file and page number.",
            );
          })
        : await render(file);
      results.push({
        id: digest(file.bytes),
        name: file.name,
        ...(file.page ? { page: file.page } : {}),
        image: {
          type: "image" as const,
          mimeType: "image/jpeg",
          data: image.toString("base64"),
        },
      });
    }
    for (const [index, file] of files.entries())
      await save(dir, results[index].id, file.bytes);
    return results;
  } catch (error) {
    if (error instanceof FileError) throw error;
    throw new FileError("Could not store these attachments.");
  } finally {
    active--;
  }
}

export async function readFileReceipt(
  dir: string,
  id: string,
): Promise<Buffer> {
  const unavailable = new FileError(
    "This attachment is missing or has changed.",
  );
  if (!/^[a-f0-9]{64}$/.test(id)) throw unavailable;
  try {
    if (!(await lstat(join(dir, "files"))).isDirectory()) throw unavailable;
    const file = await open(
      join(dir, "files", id),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > maxBytes) throw unavailable;
      const bytes = Buffer.alloc(stat.size);
      const { bytesRead } = await file.read(bytes);
      if (bytesRead !== stat.size || digest(bytes) !== id) throw unavailable;
      return bytes;
    } finally {
      await file.close();
    }
  } catch {
    throw unavailable;
  }
}
