/**
 * Unified Isomorphic JSON & Non-Thought Response Extraction Utility.
 * Safely handles Gemini 2.5 / 3.x / 4.x responses including:
 * - Thinking parts (`part.thought === true`) skipped before reading text
 * - Markdown fences (closed or unclosed ```json ... ```)
 * - Prose preambles/postambles surrounding a JSON object/array
 * - Unescaped control chars / raw newlines inside JSON string literals
 * - JS comments (// or /* ... * /) outside string literals
 * - Trailing commas before } or ]
 * - Truncated JSON (unclosed strings, dangling keys/colons, stacked brackets/braces)
 */

export function extractNonThoughtText(data: any): string {
  if (!data) return '';
  if (typeof data === 'string') return data;

  const candidates = data?.candidates;
  if (Array.isArray(candidates) && candidates.length > 0) {
    const parts = candidates[0]?.content?.parts;
    if (Array.isArray(parts) && parts.length > 0) {
      const nonThoughtParts = parts
        .filter((p: any) => p && typeof p.text === 'string' && !p.thought)
        .map((p: any) => p.text);
      if (nonThoughtParts.length > 0) {
        return nonThoughtParts.join('');
      }
    }
  }

  if (typeof data.text === 'string') {
    return data.text;
  }

  return '';
}

function preprocessJsonLikeString(input: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  const len = input.length;

  for (let i = 0; i < len; i++) {
    const ch = input[i];
    const next = i + 1 < len ? input[i + 1] : '';

    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        inString = false;
        out += ch;
        continue;
      }
      if (ch === '\n') {
        out += '\\n';
        continue;
      }
      if (ch === '\r') {
        out += '\\r';
        continue;
      }
      if (ch === '\t') {
        out += '\\t';
        continue;
      }
      const code = ch.charCodeAt(0);
      if (code < 0x20 || code === 0x7f) {
        out += ' ';
        continue;
      }
      out += ch;
    } else {
      if (ch === '"') {
        inString = true;
        out += ch;
        continue;
      }
      if (ch === '/' && next === '/') {
        while (i < len && input[i] !== '\n') i++;
        continue;
      }
      if (ch === '/' && next === '*') {
        i += 2;
        while (i < len - 1 && !(input[i] === '*' && input[i + 1] === '/')) i++;
        i += 1;
        continue;
      }
      out += ch;
    }
  }

  return out;
}

function isolateRootJsonCandidate(input: string): string {
  const trimmed = input.trim();

  const closedFence = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const candidate = closedFence
    ? closedFence[1].trim()
    : trimmed.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();

  const firstObj = candidate.indexOf('{');
  const firstArr = candidate.indexOf('[');
  let start = -1;
  if (firstObj !== -1 && firstArr !== -1) start = Math.min(firstObj, firstArr);
  else if (firstObj !== -1) start = firstObj;
  else start = firstArr;

  if (start === -1) {
    return '';
  }

  const stack: string[] = [];
  let inString = false;
  let escaped = false;

  for (let i = start; i < candidate.length; i++) {
    const ch = candidate[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      stack.push('}');
    } else if (ch === '[') {
      stack.push(']');
    } else if (ch === '}' || ch === ']') {
      if (stack.length > 0 && stack[stack.length - 1] === ch) {
        stack.pop();
        if (stack.length === 0) {
          return candidate.slice(start, i + 1).trim();
        }
      }
    }
  }

  return candidate.slice(start).trim();
}

function removeTrailingCommasOutsideStrings(input: string): string {
  let out = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch === ',') {
      let j = i + 1;
      while (j < input.length && /\s/.test(input[j])) j++;
      if (j < input.length && (input[j] === '}' || input[j] === ']')) {
        continue;
      }
    }

    out += ch;
  }

  return out;
}

function repairTruncatedJson(input: string): string {
  let s = input.trim();
  if (!s) return s;

  if (s.endsWith('\\')) {
    s = s.slice(0, -1);
  }

  const stack: string[] = [];
  let inString = false;
  let escaped = false;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      stack.push('}');
    } else if (ch === '[') {
      stack.push(']');
    } else if (ch === '}' || ch === ']') {
      if (stack.length > 0 && stack[stack.length - 1] === ch) {
        stack.pop();
      }
    }
  }

  if (inString) {
    s += '"';
  }

  s = s.replace(/,\s*$/, '');

  if (/:\s*$/.test(s)) {
    s += 'null';
  }

  if (stack[stack.length - 1] === '}') {
    const danglingKeyAfterComma = s.match(/,\s*"(?:\\.|[^"\\])*"\s*$/);
    if (danglingKeyAfterComma) {
      s = s.slice(0, s.length - danglingKeyAfterComma[0].length);
    } else {
      const danglingFirstKey = s.match(/^\{\s*"(?:\\.|[^"\\])*"\s*$/);
      if (danglingFirstKey) {
        s = '{';
      }
    }
  }

  s = s.replace(/:\s*(?:tru|tr|t|fals|fal|fa|f|nul|nu|n)\s*$/i, ': null');
  s = s.replace(/(\d+)\.\s*$/, '$1');
  s = s.replace(/,\s*$/, '');

  s = removeTrailingCommasOutsideStrings(s);

  const finalStack: string[] = [];
  inString = false;
  escaped = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') finalStack.push('}');
    else if (ch === '[') finalStack.push(']');
    else if ((ch === '}' || ch === ']') && finalStack[finalStack.length - 1] === ch) {
      finalStack.pop();
    }
  }

  while (finalStack.length > 0) {
    s += finalStack.pop();
  }

  return s;
}

export function extractAndRepairJson<T = any>(rawText: string): T {
  if (!rawText || typeof rawText !== 'string') {
    throw new Error('Model output is empty or non-string.');
  }

  const trimmed = rawText.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed) as T;
    } catch {
      // Fall through to structured isolation and repair
    }
  }

  const isolated = isolateRootJsonCandidate(rawText);
  if (!isolated) {
    throw new Error('Model output contains no structural JSON elements ({ or [).');
  }

  try {
    return JSON.parse(isolated) as T;
  } catch {
    const cleaned = removeTrailingCommasOutsideStrings(preprocessJsonLikeString(isolated));
    try {
      return JSON.parse(cleaned) as T;
    } catch {
      const repaired = repairTruncatedJson(cleaned);
      return JSON.parse(repaired) as T;
    }
  }
}

export function safeParseJson<T = any>(rawText: string, fallback: T): T {
  try {
    return extractAndRepairJson<T>(rawText);
  } catch {
    return fallback;
  }
}
