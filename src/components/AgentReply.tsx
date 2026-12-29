import { memo } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

// Polls replace the session snapshot even when most replies are unchanged.
export const AgentReply = memo(function AgentReply({ text }: { text: string }) {
  return <div className="min-w-0 space-y-3 leading-relaxed [overflow-wrap:anywhere] [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground [&_p]:whitespace-pre-line [&_ul]:list-disc [&_ol]:list-decimal [&_ul]:pl-5 [&_ol]:pl-5 [&_li]:my-1 [&_hr]:my-4 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-3 [&_code]:rounded-sm [&_code]:bg-muted [&_code]:px-1 [&_code]:text-[0.9em]">
    <Markdown remarkPlugins={[remarkGfm]} skipHtml components={{
      h1: ({children}) => <h2 className="text-lg font-semibold">{children}</h2>,
      h2: ({children}) => <h3 className="text-base font-semibold">{children}</h3>,
      h3: ({children}) => <h4 className="font-semibold">{children}</h4>,
      h4: ({children}) => <h5 className="font-semibold">{children}</h5>,
      h5: ({children}) => <h6 className="font-semibold">{children}</h6>,
      h6: ({children}) => <h6 className="font-semibold">{children}</h6>,
      // Never fetch remote images automatically from a model response.
      img: ({alt}) => alt || null,
      a: ({href, children}) => href
        ? <a href={href} target="_blank" rel="noopener noreferrer" className="font-medium underline underline-offset-2 hover:text-primary">{children}</a>
        : children,
      table: ({children}) => <div className="overflow-x-auto rounded-md border">
        <table className="w-full text-left text-sm [&_th]:bg-muted [&_th]:font-semibold [&_td]:border-t [&_th]:px-3 [&_td]:px-3 [&_th]:py-2 [&_td]:py-2 [&_td]:min-w-24">{children}</table>
      </div>,
    }}>{text}</Markdown>
  </div>;
});
