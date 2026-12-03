/**
 * llm-check.ts — Run with: npm run llm:check
 *
 * Prints distinct results:
 *   OK             (got a valid response)
 *   OVERLOADED     (503)
 *   RATE_LIMITED   (429)
 *   INVALID_KEY    (401 / 403)
 *   MODEL_NOT_FOUND(404)
 *   NETWORK        (network / timeout error)
 *
 * Exits 0 on OK; exits non-zero (1) on any failure.
 * NEVER prints API keys or passcodes.
 */
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';

function findWorkspaceRoot(startDir: string): string {
  let cur = startDir;
  while (cur !== path.dirname(cur)) {
    if (fs.existsSync(path.join(cur, 'package.json')) && fs.existsSync(path.join(cur, 'packages'))) {
      return cur;
    }
    cur = path.dirname(cur);
  }
  return startDir;
}

const rootDir = findWorkspaceRoot(process.cwd());
dotenv.config({ path: path.join(rootDir, '.env') });
dotenv.config();

const LLM_PROVIDER = (process.env.LLM_PROVIDER || 'gemini').toLowerCase();
const LLM_MOCK = process.env.LLM_MOCK?.toLowerCase() === 'true';

if (LLM_MOCK) {
  console.log('OK');
  process.exit(0);
}

// Optional model override from CLI flag: --model=<name>
const modelArg = process.argv.find((a) => a.startsWith('--model='))?.split('=')[1]?.trim();

const TEST_PROMPT = 'Reply with exactly this JSON and nothing else: {"title":"ok","summary":"test","decisions":[],"action_items":[]}';

async function checkGemini(): Promise<void> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  const model = modelArg || (process.env.GEMINI_MODEL || 'gemini-3.8-flash').trim();

  if (!apiKey) {
    console.log('INVALID_KEY');
    process.exit(1);
  }

  let response: Response;
  try {
    response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: TEST_PROMPT }] }],
          generationConfig: { temperature: 0 },
        }),
        signal: AbortSignal.timeout(30000),
      }
    );
  } catch (_netErr) {
    console.log('NETWORK');
    process.exit(1);
  }

  if (!response.ok) {
    const status = response.status;
    if (status === 503) {
      console.log('OVERLOADED');
    } else if (status === 429) {
      console.log('RATE_LIMITED');
    } else if (status === 401 || status === 403) {
      console.log('INVALID_KEY');
    } else if (status === 404) {
      console.log('MODEL_NOT_FOUND');
    } else {
      console.log(`ERROR_${status}`);
    }
    process.exit(1);
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    console.log('INVALID_JSON');
    process.exit(1);
  }

  const text = (data as any)?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) {
    console.log('INVALID_JSON');
    process.exit(1);
  }

  console.log('OK');
  process.exit(0);
}

async function checkOpenAi(): Promise<void> {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  const model = modelArg || (process.env.OPENAI_MODEL || 'gpt-4o-mini').trim();

  if (!apiKey) {
    console.log('INVALID_KEY');
    process.exit(1);
  }

  let response: Response;
  try {
    response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: TEST_PROMPT }],
        response_format: { type: 'json_object' },
        temperature: 0,
        max_tokens: 100,
      }),
      signal: AbortSignal.timeout(30000),
    });
  } catch (_netErr) {
    console.log('NETWORK');
    process.exit(1);
  }

  if (!response.ok) {
    const status = response.status;
    if (status === 503) {
      console.log('OVERLOADED');
    } else if (status === 429) {
      console.log('RATE_LIMITED');
    } else if (status === 401 || status === 403) {
      console.log('INVALID_KEY');
    } else if (status === 404) {
      console.log('MODEL_NOT_FOUND');
    } else {
      console.log(`ERROR_${status}`);
    }
    process.exit(1);
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    console.log('INVALID_JSON');
    process.exit(1);
  }

  const content = (data as any)?.choices?.[0]?.message?.content;
  if (!content) {
    console.log('INVALID_JSON');
    process.exit(1);
  }

  console.log('OK');
  process.exit(0);
}

if (LLM_PROVIDER === 'openai') {
  checkOpenAi().catch(() => {
    console.log('NETWORK');
    process.exit(1);
  });
} else {
  checkGemini().catch(() => {
    console.log('NETWORK');
    process.exit(1);
  });
}
