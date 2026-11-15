import type { AgentPromptAttachment } from "#/workflow/core/agent-protocol";

export const MAX_ATTACHMENTS = 8;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_TOTAL_ATTACHMENT_BYTES = 25 * 1024 * 1024;

const MIME_BY_EXTENSION: Record<string, string> = {
  avif: "image/avif",
  bmp: "image/bmp",
  gif: "image/gif",
  ico: "image/x-icon",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  svg: "image/svg+xml",
  webp: "image/webp",
  pdf: "application/pdf",
  json: "application/json",
  md: "text/markdown",
  txt: "text/plain",
  csv: "text/csv",
  html: "text/html",
  css: "text/css",
  js: "text/javascript",
  jsx: "text/javascript",
  ts: "text/typescript",
  tsx: "text/typescript",
  yml: "application/yaml",
  yaml: "application/yaml",
  toml: "application/toml",
  xml: "application/xml",
  sh: "application/x-sh",
  sql: "application/sql",
};

const TEXT_EXTENSIONS = new Set([
  "c",
  "cfg",
  "conf",
  "cpp",
  "cs",
  "css",
  "csv",
  "env",
  "go",
  "h",
  "hpp",
  "html",
  "ini",
  "java",
  "js",
  "json",
  "jsx",
  "log",
  "md",
  "mjs",
  "php",
  "py",
  "rb",
  "rs",
  "scss",
  "sh",
  "sql",
  "svg",
  "toml",
  "ts",
  "tsx",
  "txt",
  "vue",
  "xml",
  "yaml",
  "yml",
]);

const TEXT_FILENAMES = new Set([
  ".env",
  ".gitattributes",
  ".gitignore",
  "dockerfile",
  "license",
  "makefile",
  "procfile",
  "readme",
]);

const TEXT_MIME_TYPES = new Set([
  "application/javascript",
  "application/json",
  "application/sql",
  "application/toml",
  "application/typescript",
  "application/x-sh",
  "application/xml",
  "application/x-yaml",
  "application/yaml",
]);

function newAttachmentId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return Math.random().toString(36).slice(2);
}

function extensionOf(name: string): string {
  const index = name.lastIndexOf(".");
  return index === -1 ? "" : name.slice(index + 1).toLowerCase();
}

function mimeTypeOf(file: File): string {
  if (file.type) return file.type;
  return (
    MIME_BY_EXTENSION[extensionOf(file.name)] ?? "application/octet-stream"
  );
}

function isTextLike(file: File, mimeType: string): boolean {
  if (TEXT_FILENAMES.has(file.name.toLowerCase())) return true;
  if (TEXT_EXTENSIONS.has(extensionOf(file.name))) return true;
  return mimeType.startsWith("text/") || TEXT_MIME_TYPES.has(mimeType);
}

function isImage(mimeType: string): boolean {
  // SVG is text and travels as an embedded resource, where the agent can read
  // its markup. Raster images use ACP's first-class image block.
  return mimeType.startsWith("image/") && mimeType !== "image/svg+xml";
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () =>
      reject(reader.error ?? new Error(`Could not read ${file.name}`));
    reader.onload = () => {
      const result = String(reader.result ?? "");
      const comma = result.indexOf(",");
      if (comma === -1) {
        reject(new Error(`Could not read ${file.name}`));
        return;
      }
      resolve(result.slice(comma + 1));
    };
    reader.readAsDataURL(file);
  });
}

async function toAttachment(file: File): Promise<AgentPromptAttachment> {
  const mimeType = mimeTypeOf(file);
  const textLike = isTextLike(file, mimeType);
  return {
    id: newAttachmentId(),
    name: file.name || "attachment",
    mimeType,
    size: file.size,
    kind: !textLike && isImage(mimeType) ? "image" : "file",
    data: textLike ? undefined : await readBase64(file),
    text: textLike ? await file.text() : undefined,
  };
}

/**
 * Read browser Files into prompt attachments, enforcing the limits before the
 * WebSocket has to carry a large payload. Valid files still get added when
 * another selection is rejected.
 */
export async function prepareAttachments(
  files: File[],
  existing: AgentPromptAttachment[],
): Promise<{ attachments: AgentPromptAttachment[]; error: string | null }> {
  const accepted: AgentPromptAttachment[] = [];
  const errors: string[] = [];
  let count = existing.length;
  let totalBytes = existing.reduce((sum, file) => sum + file.size, 0);

  for (const file of files) {
    if (count >= MAX_ATTACHMENTS) {
      errors.push(`You can attach up to ${MAX_ATTACHMENTS} files at once.`);
      break;
    }
    if (file.size > MAX_ATTACHMENT_BYTES) {
      errors.push(`${file.name || "That file"} is larger than 10 MB.`);
      continue;
    }
    if (totalBytes + file.size > MAX_TOTAL_ATTACHMENT_BYTES) {
      errors.push("The attachments total more than 25 MB.");
      break;
    }
    try {
      accepted.push(await toAttachment(file));
      count += 1;
      totalBytes += file.size;
    } catch (error) {
      errors.push(error instanceof Error ? error.message : String(error));
    }
  }

  return {
    attachments: accepted,
    error: errors.length > 0 ? errors.join(" ") : null,
  };
}
