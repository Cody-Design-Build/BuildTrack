import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  rm,
  stat,
  writeFile,
  symlink,
  unlink,
  readdir,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { FileError, prepareFiles, readFileReceipt } from "./files.ts";

const pixel = {
  name: "Photo.png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
};
function pages() {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] /MediaBox [0 0 200 200] >>",
    "<< /Type /Page /Parent 2 0 R /Resources << >> >>",
    "<< /Type /Page /Parent 2 0 R /Resources << >> /Contents 5 0 R >>",
    "<< /Length 17 >>\nstream\n0 0 100 100 re f\nendstream",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((obj, i) => {
    const offset = pdf.length;
    pdf += i + 1 + " 0 obj\n" + obj + "\nendobj\n";
    return String(offset).padStart(10, "0") + " 00000 n \n";
  });
  return Buffer.from(
    pdf +
      "xref\n0 6\n0000000000 65535 f \n" +
      offsets.join("") +
      "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" +
      pdf.length +
      "\n%%EOF\n",
  ).toString("base64");
}

test("Private upload receipts bind reads to the original bytes", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cdb-files-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  assert.deepEqual(await prepareFiles(dir, undefined), []);
  for (const input of [
    null,
    {},
    [pixel, pixel, pixel, pixel],
    [{ ...pixel, name: "../photo.png" }],
    [{ ...pixel, data: "?" }],
    [{ ...pixel, name: "x.jpg" }],
    [{ ...pixel, data: "AAAA".repeat(4194305) }],
    [{ ...pixel, page: 1 }],
    [
      {
        name: "bad.pdf",
        data: Buffer.from("%PDF-1.7\nnot a document").toString("base64"),
      },
    ],
  ]) {
    await assert.rejects(prepareFiles(dir, input), FileError);
  }
  assert.deepEqual(await readdir(dir), []);
  const [photo] = await prepareFiles(dir, [pixel]);
  assert.equal(photo.image.mimeType, "image/jpeg");
  assert.equal(
    (await readFileReceipt(dir, photo.id)).toString("base64"),
    pixel.data,
  );
  const path = join(dir, "files", photo.id);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  const [copy] = await prepareFiles(dir, [
    { name: "again.jpg", data: photo.image.data },
  ]);
  assert.ok(copy.image.data);
  await assert.rejects(readFileReceipt(dir, "../files/" + photo.id), FileError);
  await writeFile(path, "changed");
  await assert.rejects(readFileReceipt(dir, photo.id), FileError);
  await unlink(path);
  await symlink(join(dir, "files", copy.id), path);
  await assert.rejects(readFileReceipt(dir, photo.id), FileError);
});

test("Selected plan pages are distinct and an absent page fails the entire batch", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "cdb-plan-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const doc = { name: "plan.PDF", data: pages() };
  for (const page of [3, 0, 1.25, "2", null, 10000]) {
    await assert.rejects(
      prepareFiles(dir, [pixel, { ...doc, page }]),
      FileError,
    );
  }
  assert.deepEqual(await readdir(dir), []);
  const [a, b] = await prepareFiles(dir, [doc, { ...doc, page: 2 }]);
  assert.equal(a.page, 1);
  assert.equal(b.page, 2);
  assert.equal(a.id, b.id);
  assert.notEqual(a.image.data, b.image.data);
  assert.equal((await readFileReceipt(dir, a.id)).toString("base64"), doc.data);
});
