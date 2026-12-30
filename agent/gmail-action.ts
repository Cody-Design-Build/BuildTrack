import { reviewExpired } from "./actions.ts";

type Fields = Record<string, unknown>;
type Attachment = { url: string; filename: string; pdf: string; to: string[] };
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
  const { pdf, filename, to, url } = await prepare(budgetId);
  const preview = { to, subject, body, filename };
  const decision = await review("gmail_create_draft", {
    ...preview,
    proposalPdf: url,
  });
  if (decision !== true)
    return {
      sent: false,
      drafted: false,
      expired: decision === reviewExpired,
      declined: decision !== reviewExpired,
    };
  const draft = await invoke("gmail_create_draft", { ...preview, pdf }).catch(
    () => null,
  );
  if (
    !draft ||
    typeof draft.draftId !== "string" ||
    typeof draft.digest !== "string" ||
    typeof draft.from !== "string" ||
    draft.subject !== subject ||
    draft.body !== body ||
    draft.filename !== filename ||
    JSON.stringify(draft.to) !== JSON.stringify(to)
  )
    return {
      sent: false,
      error: "Could not verify creation. Check Gmail Drafts before retrying.",
    };
  const saved = { drafted: true, sent: false, draftId: draft.draftId };
  if (!send) return saved;
  const final = await review("gmail_send_draft", {
    from: draft.from,
    cc: "None",
    bcc: "None",
    context: "New message",
    ...preview,
    proposalPdf: url,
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
  return { ...saved, sent: true, messageId: result.messageId };
}
