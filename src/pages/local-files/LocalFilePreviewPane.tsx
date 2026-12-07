// Right-pane local file preview and explicit workflow actions for BuildTrack Local Companion Local Files.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Check,
  Code2,
  Copy,
  ExternalLink,
  File,
  FileCode,
  FileText,
  FolderOpen,
  Image as ImageIcon,
  Upload,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Empty } from '../../components/Detail';
import { Markdown } from '../../components/Markdown';
import { desktop, type LocalFilePreview } from '../../desktop';
import { fileSize } from '../../files';
import { fmtDate } from '../../model';
import { UploadLocalFileDialog } from './UploadLocalFileDialog';

function stripFrontmatter(md: string): string {
  return md.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, '');
}

function PreviewIcon({ kind }: { kind: LocalFilePreview['kind'] }) {
  if (kind === 'image') return <ImageIcon className="size-4 shrink-0 text-muted-foreground" />;
  if (kind === 'markdown' || kind === 'pdf') return <FileText className="size-4 shrink-0 text-muted-foreground" />;
  if (kind === 'text') return <FileCode className="size-4 shrink-0 text-muted-foreground" />;
  return <File className="size-4 shrink-0 text-muted-foreground" />;
}

export function LocalFilePreviewPane({
  preview,
  loading,
  error,
}: {
  preview: LocalFilePreview | null;
  loading: boolean;
  error: string | null;
}) {
  const [rawMode, setRawMode] = useState(false);
  const [copied, setCopied] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-sm text-muted-foreground">
        Loading preview…
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-6">
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error}
        </div>
      </div>
    );
  }

  if (!preview) {
    return (
      <div className="flex flex-1 items-center justify-center p-8">
        <Empty>Select a file on the left to preview it, open it natively, or attach it to BuildTrack.</Empty>
      </div>
    );
  }

  const handleCopyPath = async () => {
    try {
      await navigator.clipboard.writeText(preview.path);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setActionError('Could not copy path to clipboard.');
    }
  };

  const handleOpen = async () => {
    setActionError(null);
    try {
      await desktop()?.openLocalPath(preview.path);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not open file.');
    }
  };

  const handleReveal = async () => {
    setActionError(null);
    try {
      await desktop()?.revealLocalPath(preview.path);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Could not reveal file in folder.');
    }
  };

  const mirrorHref = preview.mirrorRecord
    ? `/${preview.mirrorRecord.collection}/${preview.mirrorRecord.id}`
    : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex flex-col gap-2.5 border-b border-border px-4 py-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <PreviewIcon kind={preview.kind} />
              <h2 className="truncate text-sm font-semibold text-foreground">{preview.name}</h2>
              <Badge variant="secondary" className="text-[10px] font-normal uppercase">
                {preview.kind}
              </Badge>
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>{fileSize(preview.size)}</span>
              <span>·</span>
              <span>Modified {fmtDate(preview.modifiedAt)}</span>
            </div>
          </div>

          {preview.kind === 'markdown' && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              onClick={() => setRawMode((v) => !v)}
            >
              <Code2 className="size-3.5" />
              {rawMode ? 'Rendered' : 'Raw'}
            </Button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <Button type="button" variant="outline" size="sm" className="h-7 gap-1.5 px-2.5 text-xs" onClick={() => void handleOpen()}>
            <ExternalLink className="size-3.5" />
            Open
          </Button>
          <Button type="button" variant="outline" size="sm" className="h-7 gap-1.5 px-2.5 text-xs" onClick={() => void handleReveal()}>
            <FolderOpen className="size-3.5" />
            Reveal
          </Button>
          <Button type="button" variant="outline" size="sm" className="h-7 gap-1.5 px-2.5 text-xs" onClick={() => void handleCopyPath()}>
            {copied ? <Check className="size-3.5 text-[var(--success-strong)]" /> : <Copy className="size-3.5" />}
            {copied ? 'Copied path' : 'Copy path'}
          </Button>
          {mirrorHref && (
            <Button type="button" variant="outline" size="sm" className="h-7 gap-1.5 px-2.5 text-xs" asChild>
              <Link to={mirrorHref}>
                Open in BuildTrack
              </Link>
            </Button>
          )}
          <Button
            type="button"
            variant="default"
            size="sm"
            className="ml-auto h-7 gap-1.5 px-2.5 text-xs"
            onClick={() => setUploadOpen(true)}
          >
            <Upload className="size-3.5" />
            Attach to BuildTrack…
          </Button>
        </div>

        {actionError && (
          <div className="rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
            {actionError}
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {preview.kind === 'markdown' && (
          rawMode ? (
            <pre className="whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/30 p-3.5 font-mono text-xs leading-relaxed text-foreground">
              {preview.text ?? ''}
            </pre>
          ) : (
            <div className="max-w-none">
              <Markdown text={stripFrontmatter(preview.text ?? '')} />
            </div>
          )
        )}

        {preview.kind === 'text' && (
          <pre className="whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/30 p-3.5 font-mono text-xs leading-relaxed text-foreground">
            {preview.text ?? ''}
          </pre>
        )}

        {preview.truncated && (preview.kind === 'markdown' || preview.kind === 'text') && (
          <p className="mt-2 text-xs text-muted-foreground">
            Preview truncated at 256 KB. Click <strong>Open</strong> to view the full file natively.
          </p>
        )}

        {preview.kind === 'image' && (
          preview.dataUrl ? (
            <div className="flex flex-col items-center gap-3">
              <img
                src={preview.dataUrl}
                alt={preview.name}
                className="max-h-[65vh] max-w-full rounded-lg border border-border object-contain shadow-xs"
              />
            </div>
          ) : (
            <div className="rounded-lg border border-border bg-muted/30 p-6 text-center text-sm text-muted-foreground">
              Image is larger than the 15 MB inline preview cap. Click <strong>Open</strong> to view it natively.
            </div>
          )
        )}

        {(preview.kind === 'pdf' || preview.kind === 'binary') && (
          <div className="flex flex-col items-center gap-3 rounded-lg border border-border bg-muted/30 p-8 text-center">
            <PreviewIcon kind={preview.kind} />
            <div className="space-y-1">
              <div className="text-sm font-medium text-foreground">{preview.name}</div>
              <div className="text-xs text-muted-foreground">
                {preview.kind === 'pdf'
                  ? 'PDF document · Open in your system PDF viewer or attach directly to a BuildTrack job, project, or contact.'
                  : `${preview.mimeType} · ${fileSize(preview.size)}`}
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              <Button type="button" variant="outline" size="sm" onClick={() => void handleOpen()}>
                <ExternalLink className="size-3.5" />
                Open natively
              </Button>
              <Button type="button" size="sm" onClick={() => setUploadOpen(true)}>
                <Upload className="size-3.5" />
                Attach to BuildTrack…
              </Button>
            </div>
          </div>
        )}
      </div>

      {uploadOpen && (
        <UploadLocalFileDialog file={preview} onClose={() => setUploadOpen(false)} />
      )}
    </div>
  );
}
