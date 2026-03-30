export interface FrontmatterParseResult {
  metadata: Record<string, string>;
  body: string;
}

export function parseMarkdownWithFrontmatter(content: string): FrontmatterParseResult {
  if (!content.startsWith("---\n")) {
    return { metadata: {}, body: content };
  }

  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/u.exec(content);
  if (match === null) {
    return { metadata: {}, body: content };
  }

  const rawFrontmatter = match[1] ?? "";
  const body = match[2] ?? "";
  const metadata: Record<string, string> = {};

  for (const line of rawFrontmatter.split("\n")) {
    if (!line.includes(":")) {
      continue;
    }
    if (line.trimStart().startsWith("-")) {
      continue;
    }

    const separatorIndex = line.indexOf(":");
    const key = line.slice(0, separatorIndex).trim();
    const value = line.slice(separatorIndex + 1).trim().replace(/^['"]|['"]$/gu, "");
    if (key.length === 0) {
      continue;
    }
    metadata[key] = value;
  }

  return { metadata, body };
}
