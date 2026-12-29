import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { source } from "./catalog.ts";

// The supervisor pins the reviewed calculator. No executable comes from a request.
export function pricing(root: string) {
  const digest = process.env.BUILDTRACK_PRICE_SHA256;
  if (!digest || !/^[a-f0-9]{64}$/.test(digest)) return;
  const base = join(root, "skills/estimating");
  const script = source(base, "scripts/price.py", false);
  if (!script || createHash("sha256").update(script).digest("hex") !== digest) return;
  const rates = source(base, "rates/rates.csv"),
    policy = source(base, "rates/policy.json");
  if (!rates || !policy) return;
  let busy = false;
  return async (args: unknown, authorized: () => Promise<boolean>) => {
    if (
      !args ||
      typeof args !== "object" ||
      Object.keys(args).length !== 3 ||
      !("rate" in args) ||
      !("quantity" in args) ||
      !("delivery" in args)
    )
      throw Error();
    const { rate, quantity, delivery } = args;
    if (
      typeof rate !== "string" ||
      !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,79}$/.test(rate) ||
      typeof quantity !== "number" ||
      !(quantity >= 0.001 && quantity <= 1000000) ||
      typeof delivery !== "string" ||
      !["self", "sub", "allowance"].includes(delivery)
    )
      throw Error();
    if (!(await authorized()) || busy) throw Error();
    busy = true;
    let dir;
    try {
      dir = await mkdtemp(join(tmpdir(), "cdb-price-"));
      const inputs = {
        "price.py": script,
        "rates.csv": rates,
        "policy.json": policy,
        "line.csv":
          "rate,qty,delivery\n" + [rate, quantity, delivery].join(",") + "\n",
      };
      for (const [name, content] of Object.entries(inputs))
        await writeFile(join(dir, name), content, { mode: 0o600 });
      const ubuntu = process.env.BUILDTRACK_UBUNTU === "1";
      const { stdout } = await promisify(execFile)(
        "/usr/bin/prlimit",
        [
          "--as=268435456",
          "--cpu=2",
          "--nofile=64",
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
          "--symlink",
          "usr/lib",
          "/lib",
          ...(ubuntu ? ["--ro-bind", "/usr/lib64", "/usr/lib64"] : []),
          "--symlink",
          ubuntu ? "usr/lib64" : "usr/lib",
          "/lib64",
          "--ro-bind",
          dir,
          "/input",
          "--chdir",
          "/input",
          "--",
          "/usr/bin/python3",
          "-ISB",
          "price.py",
          "line.csv",
          "--rates",
          "rates.csv",
          "--policy",
          "policy.json",
          "--format",
          "json",
        ],
        { env: {}, timeout: 4000, killSignal: "SIGKILL", maxBuffer: 16384 },
      );
      const line = JSON.parse(stdout).lines[0];
      if (
        !(await authorized()) ||
        line.rate !== rate ||
        typeof line.extended_price !== "string" ||
        !/^\d{1,14}\.\d{2}$/.test(line.extended_price)
      )
        throw Error();
      return {
        rate,
        quantity,
        delivery,
        unit: String(line.unit).slice(0, 30),
        extendedPrice: line.extended_price as string,
        stale: line.stale === true,
        judgment: line.source_type === "judgment",
        useLumpSum: !line.exact_unit_price,
      };
    } finally {
      busy = false;
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  };
}
