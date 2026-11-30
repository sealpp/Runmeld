export interface SearchDocument {
  path: string;
  content: string;
  kind?: string;
  sha256?: string;
}

export interface SearchMatch extends SearchDocument {
  score: number;
  excerpt: string;
}

function isCjk(value: string): boolean {
  return /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/u.test(value);
}

export function tokenize(value: string): string[] {
  const words = value.toLocaleLowerCase().match(/[\p{L}\p{N}_-]+/gu) ?? [];
  const tokens: string[] = [];
  for (const word of words) {
    tokens.push(word);
    if (!isCjk(word)) continue;
    const characters = [...word];
    tokens.push(...characters);
    for (let index = 0; index < characters.length - 1; index += 1) {
      tokens.push(`${characters[index]}${characters[index + 1]}`);
    }
  }
  return tokens;
}

function excerpt(content: string, queryTokens: readonly string[], documentTokens: readonly string[]): string {
  const normalized = content.replace(/\s+/gu, ' ').trim();
  if (normalized.length <= 280) return normalized;
  const match = queryTokens.find((token) => documentTokens.includes(token));
  if (!match) return `${normalized.slice(0, 277)}…`;
  const position = normalized.toLocaleLowerCase().indexOf(match);
  if (position < 0) return `${normalized.slice(0, 277)}…`;
  const start = Math.max(0, Math.min(position - 100, normalized.length - 280));
  return `${start > 0 ? '…' : ''}${normalized.slice(start, start + 280)}${start + 280 < normalized.length ? '…' : ''}`;
}

export function rankDocuments(documents: readonly SearchDocument[], query: string, limit = 5): SearchMatch[] {
  const queryTokens = [...new Set(tokenize(query))];
  if (!queryTokens.length || !documents.length || limit <= 0) return [];
  const tokenized = documents.map((document) => ({ document, tokens: tokenize(document.content) }));
  const averageLength = tokenized.reduce((total, { tokens }) => total + tokens.length, 0) / tokenized.length || 1;
  const documentFrequency = new Map<string, number>();
  for (const { tokens } of tokenized) {
    for (const token of new Set(tokens)) documentFrequency.set(token, (documentFrequency.get(token) ?? 0) + 1);
  }
  const totalDocuments = tokenized.length;
  const scored = tokenized.map(({ document, tokens }) => {
    const frequencies = new Map<string, number>();
    for (const token of tokens) frequencies.set(token, (frequencies.get(token) ?? 0) + 1);
    const lengthFactor = 1 - 0.75 + 0.75 * (tokens.length / averageLength);
    const score = queryTokens.reduce((total, token) => {
      const frequency = frequencies.get(token) ?? 0;
      if (!frequency) return total;
      const frequencyInDocuments = documentFrequency.get(token) ?? 0;
      const inverseDocumentFrequency = Math.log(1 + (totalDocuments - frequencyInDocuments + 0.5) / (frequencyInDocuments + 0.5));
      return total + inverseDocumentFrequency * ((frequency * 2.2) / (frequency + 1.2 * lengthFactor));
    }, 0);
    return { ...document, score, excerpt: excerpt(document.content, queryTokens, tokens) };
  });
  return scored.filter(({ score }) => score > 0).sort((left, right) => right.score - left.score || left.path.localeCompare(right.path)).slice(0, limit);
}
