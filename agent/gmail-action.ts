import { reviewExpired } from "./actions.ts";

type Fields = Record<string, unknown>;
type Attachment = {
  jobId: string;
  url: string;
  filename: string;
  pdf: string;
  to: string[];
};
export const mailSchema = {
  name: "gmail_email_proposal",
  description:
    "Create an unsent Gmail draft with the customer proposal PDF for the verified recipients. Set send true only for an explicit send request to request separate send approval.",
  inputSchema: {
    type: "object" as const,
    additionalProperties: false,
    required: ["budgetId", "subject", "body", "send"],
    properties: {
      budgetId: { type: "string" },
      subject: { type: "string", maxLength: 200 },
      body: { type: "string", maxLength: 6000 },
      send: { type: "boolean" },
    },
  },
};

export async function emailProposal(
  args: Fields,
  prepare: (id: string) => Promise<Attachment>,
  review: (tool: string, preview: Fields) => Promise<unknown>,
  invoke: (tool: string, data: Fields) => Promise<Fields>,
  link?: (job: string, budget: string, thread: string) => void,
) {
  const { budgetId, subject, body, send } = args;
  if (
    Object.keys(args).length !== 4 ||
    typeof budgetId !== "string" ||
    !budgetId ||
    typeof subject !== "string" ||
    !subject.trim() ||
    subject.length > 200 ||
    /[\p{C}\p{Zl}\p{Zp}]/u.test(subject) ||
    typeof body !== "string" ||
    !body.trim() ||
    body.length > 6000 ||
    /[\p{C}\p{Zl}\p{Zp}]/u.test(body.replace(/\n/g, "")) ||
    typeof send !== "boolean"
  )
    throw Error("Invalid proposal email");
  const { jobId, pdf, filename, to, url } = await prepare(budgetId);
  const preview = { to, subject, body, filename };
  const result = await reviewedDraft(preview, send, review, invoke, {
    pdf,
    url,
  });
  if (result.sent && link) {
    // Indexing is best effort. Never turn confirmed delivery into a retry.
    try {
      if (
        !("threadId" in result) ||
        typeof result.threadId !== "string" ||
        !/^[A-Za-z0-9_-]{1,512}$/.test(result.threadId)
      )
        return { ...result, threadLinked: false };
      link(jobId, budgetId, result.threadId);
      return { ...result, threadLinked: true };
    } catch {
      return { ...result, threadLinked: false };
    }
  }
  return result;
}

type Review = (tool: string, preview: Fields) => Promise<unknown>;
type Invoke = (tool: string, data: Fields) => Promise<Fields>;

async function reviewedDraft(
  preview: Fields,
  send: boolean,
  review: Review,
  invoke: Invoke,
  attachment?: { pdf: string; url: string },
  sender?: string,
) {
  const card = {
    context: preview.replyTo ? "Reply in existing thread" : "New message",
    cc: "None",
    bcc: "None",
    ...preview,
    ...(attachment ? { proposalPdf: attachment.url } : {}),
  };
  const decision = await review("gmail_create_draft", card);
  if (decision !== true)
    return {
      sent: false,
      drafted: false,
      expired: decision === reviewExpired,
      declined: decision !== reviewExpired,
    };
  const draft = await invoke(
    "gmail_create_draft",
    attachment ? { ...preview, pdf: attachment.pdf } : preview,
  ).catch(() => null);
  if (
    !draft ||
    typeof draft.draftId !== "string" ||
    typeof draft.digest !== "string" ||
    typeof draft.from !== "string" ||
    (sender !== undefined && draft.from !== sender) ||
    [
      "subject",
      "body",
      "filename",
      "to",
      "cc",
      "bcc",
      "replyTo",
      "replyAll",
      "threadId",
    ].some(
      (field) =>
        JSON.stringify(draft[field]) !== JSON.stringify(preview[field]),
    )
  )
    return {
      sent: false,
      error: "Could not verify creation. Check Gmail Drafts before retrying.",
    };
  const saved = { drafted: true, sent: false, draftId: draft.draftId };
  if (!send) return saved;
  const final = await review("gmail_send_draft", {
    from: draft.from,
    ...card,
  });
  if (final !== true)
    return {
      ...saved,
      expired: final === reviewExpired,
      declined: final !== reviewExpired,
    };
  const result = await invoke("gmail_send_draft", {
    draftId: draft.draftId,
    digest: draft.digest,
  }).catch(() => null);
  if (typeof result?.messageId !== "string" || !result.messageId)
    return {
      error:
        "Send unverified. Check Gmail Sent and Drafts. Do not retry automatically.",
    };
  return {
    ...saved,
    sent: true,
    messageId: result.messageId,
    threadId: result.threadId,
  };
}

const addresses = {
  type: "array",
  maxItems: 20,
  items: { type: "string", format: "email" },
};
const message = {
  body: { type: "string", maxLength: 6000 },
  send: {
    type: "boolean",
    description:
      "Only true when delivery explicitly requested. Requires separate approval.",
  },
};
export const composeSchemas = [
  {
    name: "gmail_compose",
    description:
      "Create a new plain-text email draft, optionally followed by reviewed delivery.",
    inputSchema: {
      type: "object" as const,
      additionalProperties: false,
      required: ["to", "subject", "body", "send"],
      properties: {
        to: addresses,
        cc: addresses,
        bcc: addresses,
        subject: { type: "string", maxLength: 200 },
        ...message,
      },
    },
  },
  {
    name: "gmail_reply",
    description:
      "Reply in a Gmail thread using the recipients and subject from the original message.",
    inputSchema: {
      type: "object" as const,
      additionalProperties: false,
      required: ["messageId", "replyAll", "body", "send"],
      properties: {
        messageId: { type: "string" },
        replyAll: { type: "boolean" },
        ...message,
      },
    },
  },
];

function recipients(value: unknown) {
  if (
    !Array.isArray(value) ||
    value.length > 20 ||
    !value.every(
      (v) =>
        typeof v === "string" &&
        v.length <= 254 &&
        /^[A-Za-z0-9_.%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(v),
    )
  )
    throw Error("Invalid addresses");
  return value;
}
export async function mailboxAction(
  name: string,
  args: Fields,
  review: Review,
  invoke: Invoke,
) {
  if (name === "gmail_modify_message") {
    const preview = await invoke("gmail_preview_modify", args);
    if (
      !preview.account ||
      preview.id !== args.id ||
      preview.action !== args.action ||
      preview.labelId !== args.labelId
    )
      throw Error("Invalid preview");
    const decision = await review(name, preview);
    if (decision !== true)
      return decision === reviewExpired
        ? { expired: true }
        : { declined: true };
    return invoke(name, args).catch(() => ({
      error: "Change unverified. Check the message before retrying.",
    }));
  }
  const schema = composeSchemas.find((t) => t.name === name);
  const { body, send } = args;
  if (
    !schema ||
    Object.keys(args).some(
      (k) => !Object.hasOwn(schema.inputSchema.properties, k),
    ) ||
    typeof body !== "string" ||
    !body.trim() ||
    body.length > 6000 ||
    /[\p{C}\p{Zl}\p{Zp}]/u.test(body.replace(/\n/g, "")) ||
    typeof send !== "boolean"
  )
    throw Error("Invalid message");
  let fields: Fields = {};
  let sender: string | undefined;
  let source = args;
  if (name === "gmail_reply") {
    const { messageId, replyAll } = args;
    if (typeof messageId !== "string" || typeof replyAll !== "boolean")
      throw Error("Missing reply target");
    source = await invoke("gmail_prepare_reply", { messageId, replyAll });
    if (
      typeof source.from !== "string" ||
      source.replyTo !== messageId ||
      source.replyAll !== replyAll ||
      typeof source.threadId !== "string"
    )
      throw Error("Wrong thread");
    sender = source.from;
    fields = { replyTo: messageId, threadId: source.threadId, replyAll };
  }
  const { subject } = source;
  const to = recipients(source.to);
  if (
    !to.length ||
    typeof subject !== "string" ||
    !subject.trim() ||
    subject.length > 200 ||
    /[\p{C}\p{Zl}\p{Zp}]/u.test(subject)
  )
    throw Error("Invalid message");
  for (const key of ["cc", "bcc"])
    if (source[key] !== undefined) fields[key] = recipients(source[key]);
  return reviewedDraft(
    { to, ...fields, subject, body },
    send,
    review,
    invoke,
    undefined,
    sender,
  );
}
