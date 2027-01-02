import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import { createServer } from "node:net";
import { once } from "node:events";

test(
  "only BuildTrack can launch a hosted workspace and each member needs their own Codex grant",
  { timeout: 30000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "cdb-hosted-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const portProbe = createServer().listen(0, "127.0.0.1");
    await once(portProbe, "listening");
    const address = portProbe.address();
    assert.ok(address && typeof address === "object");
    const port = address.port;
    await portProbe[Symbol.asyncDispose]();
    const a = crypto.randomUUID(),
      b = crypto.randomUUID(),
      company = crypto.randomUUID();
    const fixture = join(root, "fixture.mjs");
    await writeFile(
      fixture,
      `
import { ModelRuntime } from "${import.meta.resolve("@earendil-works/pi-coding-agent")}";
import {writeFileSync} from "node:fs";
ModelRuntime.create=async ({authPath})=>({
 async login(provider,method,interaction){
 if(provider!=="openai-codex"||method!=="oauth"||await interaction.prompt({type:"select",options:[{id:"device_code"}]})!=="device_code") throw Error();
 interaction.notify({type:"device_code",userCode:"EXAMPLE"});
 writeFileSync(authPath,'{"openai-codex":{"type":"oauth"}}');
 },async dispose(){}
});
globalThis.fetch=async(url,opts)=>{
const id=opts.headers.Authorization.split(" ")[1];
if(!["${a}","${b}"].includes(id))return new Response("",{status:401});
if(url.includes("/company_members?"))return Response.json([{company_id:"${company}",user_id:id,workspace_enabled:true,role:id==="${a}"?"admin":"member"}]);
return Response.json(url.endsWith("/user")?{id,email:id+"@example.org",email_confirmed_at:"today"}:[{company_id:"${company}",user_id:id}]);
};`,
    );
    await mkdir(join(root, "skills/humanizer"), { recursive: true });
    await writeFile(
      join(root, "skills/humanizer/SKILL.md"),
      "Example guidance",
    );
    await mkdir(join(root, "workflows"));
    await writeFile(
      join(root, "workflows/catalog.json"),
      JSON.stringify({ version: 1, workflows: [] }),
    );
    const git = (...args: string[]) =>
      execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
    git("init", "-q");
    git(
      "remote",
      "add",
      "origin",
      "https://example.invalid/company/procedures.git",
    );
    git("add", "skills", "workflows");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@localhost",
      "commit",
      "-qm",
      "Fixture",
    );
    git(
      "update-ref",
      "refs/remotes/origin/main",
      git("rev-parse", "HEAD").trim(),
    );
    const child = spawn(
      process.execPath,
      ["--import", fixture, "--import", "./temporary.ts", "team.ts", "--supabase", "--temporary-parent=" + process.pid],
      {
        env: {
          ...process.env,
          PORT: String(port),
          BUILDTRACK_TEAM: root,
          BUILDTRACK_OPERATIONS: root,
          BUILDTRACK_GIT_RELEASES: "1",
          BUILDTRACK_OPERATIONS_REMOTE:
            "https://example.invalid/company/procedures.git",
          BUILDTRACK_APP_ORIGIN: "https://app.example.org",
          BUILDTRACK_AGENT_ORIGIN: "https://worker.example.org",
          BUILDTRACK_COMPANY_ID: company,
          BUILDTRACK_SUPABASE_URL: "https://example.invalid",
          BUILDTRACK_SUPABASE_PUBLISHABLE_KEY: "test",
        },
        stdio: ["ignore", "pipe", "inherit"],
      },
    );
    t.after(async () => {
      if (child.exitCode === null) {
        const exit = once(child, "exit");
        child.kill();
        await exit;
      }
    });
    await once(child.stdout, "data");
    const ai = "https://worker.example.org",
      bt = "https://app.example.org";
    function call(
      path: string,
      method: string,
      origin: string,
      cookie = "",
      bearer = "",
      employee = a,
      body: unknown = {},
    ) {
      return new Promise<{
        status: number;
        cookie: string;
        location?: string;
        allowed?: string;
        data: string;
      }>((resolve, reject) => {
        const req = request(
          {
            host: "127.0.0.1",
            port,
            path,
            method,
            headers: {
              host: "worker.example.org",
              origin,
              cookie,
              "x-forwarded-proto": "https",
              "content-type": "application/json",
              authorization: "Bearer " + bearer,
              "x-buildtrack-company": company,
              "x-buildtrack-user": employee,
            },
          },
          (res) => {
            let data = "";
            res.on("data", (c) => (data += c));
            res.on("end", () =>
              resolve({
                status: res.statusCode!,
                cookie: res.headers["set-cookie"]?.[0] ?? "",
                location: res.headers.location,
                allowed: res.headers["access-control-allow-origin"],
                data,
              }),
            );
          },
        );
        req.on("error", reject);
        req.end(method === "POST" ? JSON.stringify(body) : undefined);
      });
    }
    assert.equal((await call("/api/delegate", "POST", bt, "", a)).status, 403);
    assert.equal(
      (await call("/api/delegate", "POST", "", "", "invalid")).status,
      403,
    );
    assert.equal((await call("/api/delegate", "POST", "", "", a)).status, 403);
    const handoff = "/auth/handoff";
    assert.equal((await call(handoff, "POST", ai, "", a)).status, 403);
    assert.equal((await call(handoff, "OPTIONS", bt)).status, 204);
    assert.equal((await call(handoff, "POST", bt, "", "invalid")).status, 403);
    assert.equal((await call("/auth/login", "POST", ai)).status, 401);
    const response = await call(handoff, "POST", bt, "", a);
    assert.equal(response.status, 204);
    assert.match(response.cookie, /Secure; HttpOnly/);
    const sid = response.cookie.split(";")[0];
    assert.equal((await call("/", "GET", ai, sid)).location, "/codex");
    assert.equal((await call("/auth/codex", "POST", bt, sid)).status, 403);
    assert.equal((await call("/auth/codex", "POST", ai, sid)).status, 200);
    assert.equal((await call("/", "GET", ai, sid)).status, 200);
    assert.ok(
      (
        await readFile(
          join(root, "employees", a, ".pi/agent/auth.json"),
          "utf8",
        )
      ).includes("openai-codex"),
    );
    assert.equal(
      (await call("/api/delegate", "POST", "", "", a, a, { tool: "approve" }))
        .status,
      400,
    );
    assert.equal(
      (
        await call("/api/delegate", "POST", "", "", a, a, {
          tool: "get_task_status",
          taskId: crypto.randomUUID(),
        })
      ).status,
      404,
    );
    const inventory = await call("/api/admin/catalog", "GET", ai, sid);
    assert.equal(inventory.status, 200);
    assert.equal(
      JSON.parse(inventory.data).skills[0].instructions,
      "Example guidance",
    );
    assert.equal(
      JSON.parse((await call("/auth/me", "GET", ai, sid)).data).manageCatalog,
      true,
    );
    const draftPath = "/api/admin/drafts";
    const draft = { id: "humanizer", revision: 0, markdown: "Private changes" };
    const save = (cookie: string, origin = ai) =>
      call(draftPath, "POST", origin, cookie, "", a, draft);
    assert.equal((await save(sid, bt)).status, 403);
    assert.equal(
      (await call(draftPath, "POST", ai, sid, "", b, draft)).status,
      403,
    );
    assert.equal((await save(sid)).status, 200);
    assert.equal((await save(sid)).status, 409);
    const updated = JSON.parse(
      (await call("/api/admin/catalog", "GET", ai, sid)).data,
    );
    assert.equal(updated.skills[0].source, "Example guidance");
    assert.equal(updated.drafts[0].revision, 1);
    const testDraft = (cookie: string, revision = 1) =>
      call(draftPath + "/test", "POST", ai, cookie, "", a, {
        id: "humanizer",
        revision,
      });
    assert.equal((await testDraft(sid, 2)).status, 409);
    const tested = await testDraft(sid);
    assert.equal(tested.status, 200);
    assert.equal(JSON.parse(tested.data).revision, 1);
    assert.equal(
      JSON.parse((await call(draftPath + "/humanizer/1", "GET", ai, sid)).data)
        .markdown,
      draft.markdown,
    );
    const change = (op: string, id: string, head: string) =>
      call(draftPath + "/" + op, "POST", ai, sid, "", a, {
        id,
        head,
        revision: 1,
      });
    const base = updated.release.head;
    const stage = (revision: string) =>
      call(draftPath + "/stage", "POST", ai, sid, "", a, {
        id: "humanizer",
        revision,
      });
    assert.equal((await stage("main")).status, 400);
    assert.equal(
      JSON.parse((await stage(base)).data).markdown,
      "Example guidance",
    );
    const published = await change("publish", "humanizer", base);
    assert.equal(published.status, 200);
    const library = async () =>
      JSON.parse((await call("/api/admin/catalog", "GET", ai, sid)).data);
    assert.equal((await library()).skills[0].source, draft.markdown);
    assert.equal((await change("disable", "humanizer", base)).status, 409);
    const disabled = await change(
      "disable",
      "humanizer",
      JSON.parse(published.data).head,
    );
    assert.equal(disabled.status, 200);
    assert.deepEqual((await library()).skills.map((s: {id:string}) => s.id), ["create-new-job", "design-views", "design-data", "design-actions"]);
    assert.equal(
      (await change("restore", base, JSON.parse(disabled.data).head)).status,
      200,
    );
    assert.equal((await library()).skills[0].source, "Example guidance");
    assert.equal((await library()).release.history.length, 4);
    assert.equal(
      (await change("publish", "humanizer", (await library()).release.head))
        .status,
      409,
    );
    assert.equal(
      git("show", "HEAD:skills/humanizer/SKILL.md"),
      "Example guidance",
    );
    const native = "/native/auth/handoff";
    assert.equal((await call(native, "POST", ai, "", a)).status, 403);
    assert.equal((await call(native, "POST", bt, "", a, b)).status, 403);
    const preflight = await call("/native/api/send", "OPTIONS", bt);
    assert.equal(preflight.status, 204);
    assert.equal(preflight.allowed, bt);
    const auth = await call(native, "POST", bt, "", a);
    assert.equal(auth.status, 204);
    assert.match(auth.cookie, /^__Host-cdbNative=.*Secure; HttpOnly/);
    const active = auth.cookie.split(";")[0];
    const skillsPath = "/native/api/skills";
    const access = {
      kind: "company",
      id: "humanizer",
      audience: "tester",
      revision: 0,
    };
    const personalSkill = {
      kind: "personal",
      id: "mine",
      revision: 0,
      markdown: "private editor text",
      enabled: true,
    };
    assert.equal(
      (await call(skillsPath, "POST", bt, active, "", a, access)).status,
      200,
    );
    assert.equal(
      (await call(skillsPath, "POST", bt, active, "", a, access)).status,
      409,
    );
    assert.equal(
      (await call(skillsPath, "POST", bt, active, "", a, personalSkill)).status,
      200,
    );
    assert.equal(
      (await call(skillsPath, "GET", bt, active, "", b)).status,
      403,
    );
    const catalogPath = "/native/api/admin/catalog";
    assert.equal((await call(catalogPath, "GET", bt, active)).status, 200);
    assert.equal((await call(catalogPath, "GET", bt, sid)).status, 401);
    assert.equal((await call(catalogPath, "GET", ai, active)).status, 403);
    assert.equal((await call(catalogPath, "POST", bt, active)).status, 405);
    assert.equal(
      (await call("/native/api/admin/drafts/humanizer/1", "GET", bt, active))
        .status,
      200,
    );
    const status = "/native/auth/codex";
    assert.equal((await call(status, "GET", bt, sid)).status, 401);
    assert.equal((await call(status, "GET", ai, active)).status, 403);
    assert.equal((await call(status, "GET", bt, active, "", b)).status, 403);
    assert.equal(
      JSON.parse((await call(status, "GET", bt, active)).data).connected,
      true,
    );
    for (const route of [
      "context",
      "brief",
      "file",
      "update",
      "workflows",
      "reviews",
      "invite",
      "copies",
      "admin/reviews",
      "admin/drafts",
      "admin/drafts/publish",
    ]) {
      const path = "/native/api/" + route;
      assert.equal((await call(path, "OPTIONS", bt)).status, 204);
      assert.equal((await call(path, "OPTIONS", ai)).status, 403);
      assert.equal(
        (
          await call(
            path,
            route === "context" ? "GET" : "POST",
            bt,
            active,
            "",
            b,
          )
        ).status,
        403,
      );
    }
    assert.equal(
      (await call("/native/api/update", "POST", bt, active)).status,
      400,
    );
    assert.equal(
      (await call("/native/auth/logout", "POST", bt, active)).status,
      200,
    );
    assert.equal((await call(status, "GET", bt, active)).status, 401);
    assert.equal((await call("/", "GET", ai, sid)).status, 200);
    const other = (await call(handoff, "POST", bt, "", b)).cookie.split(";")[0];
    assert.equal((await call("/", "GET", ai, other)).location, "/codex");
    assert.equal((await call("/api/activity", "GET", ai, other)).status, 403);
    assert.equal(
      (await call("/api/admin/catalog", "GET", ai, other)).status,
      403,
    );
    assert.equal((await save(other)).status, 403);
    assert.equal(
      (await call(draftPath + "/humanizer/1", "GET", ai, other)).status,
      403,
    );
    assert.equal((await testDraft(other)).status, 403);
    const second = (await call(native, "POST", bt, "", b, b)).cookie.split(
      ";",
    )[0];
    const memberSkills = await call(skillsPath, "GET", bt, second, "", b);
    assert.equal(memberSkills.status, 200);
    const memberLibrary = JSON.parse(memberSkills.data);
    assert.deepEqual(memberLibrary.company.map((skill: {id:string}) => skill.id), ["create-new-job", "design-views", "design-data", "design-actions"]);
    assert.equal(memberLibrary.admin, false);
    assert.deepEqual(memberLibrary.personal, []);
    assert.equal(
      (
        await call(skillsPath, "POST", bt, second, "", b, {
          ...access,
          revision: 1,
        })
      ).status,
      403,
    );
    assert.equal(
      (await call(skillsPath, "POST", bt, second, "", b, personalSkill)).status,
      200,
    );
    assert.equal(
      (await call(catalogPath, "GET", bt, second, "", b)).status,
      403,
    );
    assert.equal(
      (await call("/native/api", "GET", bt, second, "", b)).status,
      403,
    );
    assert.equal(
      (await call("/native/api/send", "POST", bt, second, "", a)).status,
      403,
    );
    assert.equal((await call(status, "POST", bt, second, "", b)).status, 200);
    const device = JSON.parse(
      (await call(status, "GET", bt, second, "", b)).data,
    );
    assert.equal(device.connected, true);
    assert.equal(device.username, b + "@example.org");
    const submit = (body: unknown) =>
      call("/api/reviews", "POST", ai, other, "", b, body);
    const proposal = {
      title: "Weekly bids",
      prompt: "Wait five business days. Draft only.",
      inputs: ["Job"],
    };
    assert.equal(
      (await submit({ ...proposal, transcript: "private" })).status,
      400,
    );
    assert.equal(
      (await submit({ ...proposal, prompt: "Contact person@example.com" }))
        .status,
      400,
    );
    const invite = await call("/api/invite", "POST", ai, sid, "", a);
    assert.equal(invite.status, 200);
    const code = JSON.parse(invite.data).code;
    const sendCopy = () =>
      call("/api/copies", "POST", ai, other, "", b, {
        code,
        workflow: proposal,
      });
    assert.equal((await sendCopy()).status, 200);
    assert.equal((await sendCopy()).status, 409);
    assert.deepEqual(
      JSON.parse((await call("/api/copies", "GET", ai, other)).data),
      [],
    );
    const inbox = JSON.parse((await call("/api/copies", "GET", ai, sid)).data);
    assert.equal(inbox[0].workflow.prompt, proposal.prompt);
    assert.equal((await library()).reviews.length, 0);
    const submitted = await submit(proposal);
    assert.equal(submitted.status, 200);
    const queue = (await library()).reviews;
    assert.equal(queue.length, 1);
    assert.equal(queue[0].workflow.prompt, proposal.prompt);
    const approval = {
      id: queue[0].id,
      head: (await library()).release.head,
      action: "approve",
    };
    assert.equal(
      (await call("/api/admin/reviews", "POST", ai, other, "", b, approval))
        .status,
      403,
    );
    assert.equal(
      (await call("/api/admin/reviews", "POST", ai, sid, "", a, approval))
        .status,
      200,
    );
    assert.equal((await library()).workflows[0].title, proposal.title);
    assert.equal((await library()).reviews.length, 0);
    assert.equal(
      (await call("/api/admin/reviews", "POST", ai, sid, "", a, approval))
        .status,
      409,
    );
    await call("/auth/logout", "POST", ai, sid);
    assert.equal((await call("/api/activity", "GET", ai, sid)).status, 401);
  },
);
