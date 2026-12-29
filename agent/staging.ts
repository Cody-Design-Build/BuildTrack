import { execFile } from "node:child_process";

// Read in memory. No archive entry becomes a filesystem path or command.
const inspect = String.raw`
import io, re, stat, sys, zipfile, resource
resource.setrlimit(resource.RLIMIT_AS,(96*1024**2,96*1024**2))
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:
    files=archive.infolist()
    if len(files)>64 or sum(f.file_size for f in files)>524288: raise ValueError()
    names=set()
    skills=[]
    for f in files:
        name=f.filename.rstrip("/")
        if f.orig_filename!=f.filename or len(name)>240 or not re.fullmatch(r"[a-zA-Z0-9_-]+(?:/[a-zA-Z0-9_-]+)*(?:\.md)?",name): raise ValueError()
        if name.lower() in names: raise ValueError()
        names.add(name.lower())
        mode=f.external_attr>>16
        if f.is_dir(): continue
        if stat.S_IFMT(mode) not in (0,stat.S_IFREG) or mode&0o111 or not name.endswith(".md") or f.file_size>65536: raise ValueError()
        if name.split("/")[-1]=="SKILL.md": skills.append(f)
    if len(skills)!=1: raise ValueError()
    sys.stdout.buffer.write(archive.read(skills[0]))
`;
export async function stageArchive(encoded: unknown) {
  if (
    typeof encoded !== "string" ||
    encoded.length > 360000 ||
    !/^[A-Za-z0-9+/]+=*$/.test(encoded)
  )
    throw Error();
  const input = Buffer.from(encoded, "base64");
  if (input.length > 262144) throw Error();
  const bytes = await new Promise<Buffer>((resolve, reject) => {
    const child = execFile(
      "/usr/bin/python3",
      ["-I", "-c", inspect],
      { env: {}, timeout: 3000, maxBuffer: 65536, encoding: "buffer" },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
    child.stdin!.on("error", reject);
    child.stdin!.end(input);
  });
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (!text.trim() || text.includes("\0")) throw Error();
  return text;
}
