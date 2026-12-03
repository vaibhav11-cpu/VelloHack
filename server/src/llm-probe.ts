/**
 * llm-probe.ts — Run with: npm run llm:probe
 *
 * Calls ListModels for the configured GEMINI_API_KEY, lists models supporting
 * generateContent, and probes up to 6 text models with a tiny prompt (20s timeout).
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

const apiKey = process.env.GEMINI_API_KEY?.trim();
if (!apiKey) {
  console.error('INVALID_KEY: GEMINI_API_KEY is not set.');
  process.exit(1);
}

const TEST_PROMPT = 'Reply with exactly: OK';

async function main(): Promise<void> {
  const lmRes = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`, {
    signal: AbortSignal.timeout(20000),
  });

  if (!lmRes.ok) {
    console.error(`ListModels failed with HTTP ${lmRes.status}`);
    process.exit(1);
  }

  const lmJson = (await lmRes.json()) as {
    models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
  };

  const genModels = (lmJson.models ?? [])
    .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
    .map((m) => (m.name || '').replace(/^models\//, ''))
    .filter(Boolean);

  console.log(`Models supporting generateContent (${genModels.length}):`);
  for (const m of genModels) {
    console.log(`  - ${m}`);
  }

  // Probe configured GEMINI_MODELS first, then fill up to 6 text Gemini models
  const configured = (process.env.GEMINI_MODELS || '')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);

  const textCandidates = genModels.filter(
    (m) =>
      m.startsWith('gemini-') &&
      !m.includes('embedding') &&
      !m.includes('image') &&
      !m.includes('tts') &&
      !m.includes('robotics') &&
      !m.includes('computer-use') &&
      !m.includes('customtools')
  );

  const probeList = [...new Set([...configured, ...textCandidates])].slice(0, 6);

  console.log('\nModel Probe Table (20s timeout each):');
  console.log('Model | Result | Response Time');
  console.log('---|---|---');

  for (const model of probeList) {
    const t0 = Date.now();
    let result = 'OTHER';
    try {
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: TEST_PROMPT }] }],
            generationConfig: { temperature: 0, maxOutputTokens: 16 },
          }),
          signal: AbortSignal.timeout(20000),
        }
      );

      if (r.ok) {
        const j = (await r.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
        result = j?.candidates?.[0]?.content?.parts?.[0]?.text ? 'OK' : 'OTHER';
      } else if (r.status === 503) {
        result = 'OVERLOADED';
      } else if (r.status === 429) {
        result = 'RATE_LIMITED';
      } else if (r.status === 404) {
        result = 'NOT_FOUND';
      } else {
        result = `OTHER(${r.status})`;
      }
    } catch {
      result = 'OTHER';
    }
    const elapsedMs = Date.now() - t0;
    console.log(`${model} | ${result} | ${elapsedMs}ms`);
  }
}

main().catch((err) => {
  console.error('Probe failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
