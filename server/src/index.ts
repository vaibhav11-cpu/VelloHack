import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { getDatabase } from './db/connection.js';
import { createServer } from './server.js';

export { createServer } from './server.js';
export type { VinxaServerInstance, CreateServerOptions, IpRateLimitState } from './server.js';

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

// Determine if we should automatically boot the server
const isTest = process.env.NODE_ENV === 'test' || process.argv.some(arg => arg.includes('test'));

if (!isTest) {
  // Initialize database
  getDatabase();

  const PORT = parseInt(process.env.PORT || process.env.WS_PORT || '3001', 10);
  const APP_PASSCODE = process.env.APP_PASSCODE?.trim();

  if (!APP_PASSCODE) {
    console.error('FATAL: APP_PASSCODE environment variable is not set. Refusing to start server.');
    process.exit(1);
  }

  // STT Configuration validation: Mock STT is strictly opt-in via STT_MOCK=true
  const DEEPGRAM_API_KEY = process.env.DEEPGRAM_API_KEY?.trim();
  const STT_MOCK = process.env.STT_MOCK?.toLowerCase() === 'true';

  if (!DEEPGRAM_API_KEY && !STT_MOCK) {
    console.error('\n================================================================');
    console.error('FATAL: DEEPGRAM_API_KEY is not configured and STT_MOCK is not true.');
    console.error('Vinxa Live refuses to start without valid speech-to-text configuration.');
    console.error('To resolve this, choose one of the following:');
    console.error('  1. Real STT: Set DEEPGRAM_API_KEY=your_key in .env');
    console.error('  2. Mock STT: Set STT_MOCK=true in .env to explicitly opt into simulation.');
    console.error('================================================================\n');
    process.exit(1);
  }

  // LLM Configuration validation: Mock LLM is strictly opt-in via LLM_MOCK=true
  const LLM_PROVIDER = (process.env.LLM_PROVIDER || 'gemini').toLowerCase();
  const GEMINI_API_KEY = process.env.GEMINI_API_KEY?.trim();
  const GEMINI_MODEL = (process.env.GEMINI_MODEL || '').trim();
  const OPENAI_API_KEY = process.env.OPENAI_API_KEY?.trim();
  const LLM_MOCK = process.env.LLM_MOCK?.toLowerCase() === 'true';

  const hasLlmKey = LLM_PROVIDER === 'openai' ? !!OPENAI_API_KEY : !!GEMINI_API_KEY;

  if (!hasLlmKey && !LLM_MOCK) {
    console.error('\n================================================================');
    console.error(`FATAL: No API key configured for LLM provider "${LLM_PROVIDER}" and LLM_MOCK is not true.`);
    console.error('Vinxa Live refuses to start without valid LLM configuration.');
    console.error('To resolve this, choose one of the following:');
    console.error(`  1. Real LLM: Set ${LLM_PROVIDER === 'openai' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY'}=your_key in .env`);
    console.error('  2. Mock LLM: Set LLM_MOCK=true in .env to explicitly opt into simulation.');
    console.error('================================================================\n');
    process.exit(1);
  }

  // Validate Gemini model names against ListModels at startup
  let resolvedGeminiModels: string[] = [];
  if (LLM_PROVIDER === 'gemini' && !LLM_MOCK && GEMINI_API_KEY) {
    const { validateGeminiModelsWithListModels, parseGeminiModels } = await import('./providers/llm.js');
    resolvedGeminiModels = parseGeminiModels(process.env);

    const check = await validateGeminiModelsWithListModels(GEMINI_API_KEY, resolvedGeminiModels);
    if (!check.valid) {
      console.error('\n================================================================');
      console.error(`FATAL: Gemini model validation failed (${check.source}).`);
      console.error(check.error || `Invalid model(s): ${check.invalidModels.join(', ')}`);
      console.error('Update GEMINI_MODELS in .env to valid models (run "npm run llm:probe" to inspect).');
      console.error('Run "npm run llm:check" to test your LLM configuration.');
      console.error('================================================================\n');
      process.exit(1);
    }

    const srcLabel = check.source === 'list_models' ? 'ListModels' : 'allowlist fallback';
    console.log(`✅ LLM Gemini models validated (${srcLabel}): ${resolvedGeminiModels.join(' -> ')}`);

    if (OPENAI_API_KEY) {
      console.log(`✅ OpenAI secondary fallback provider configured (${process.env.OPENAI_MODEL || 'gpt-4o-mini'})`);
    }
  }

  const sttModeLabel = STT_MOCK ? 'mock' : `deepgram (${process.env.DEEPGRAM_MODEL || 'nova-3'})`;
  const llmModeLabel = LLM_MOCK
    ? 'mock'
    : `${LLM_PROVIDER} (${LLM_PROVIDER === 'openai' ? (process.env.OPENAI_MODEL || 'gpt-4o-mini') : (resolvedGeminiModels.join(', ') || GEMINI_MODEL || 'gemini-3.8-flash')})`;

  createServer({ port: PORT })
    .then(({ port }) => {
      console.log(`🚀 Vinxa Live Server running on http://localhost:${port}`);
      console.log(`🎙️ WebSocket ready on ws://localhost:${port}`);
      console.log(`🧠 Provider Modes: STT=${sttModeLabel}, LLM=${llmModeLabel}`);
      console.log(`🔒 Access Passcode configured: ${APP_PASSCODE ? 'YES' : 'NO'}`);
    })
    .catch((err) => {
      console.error('FATAL: Failed to start Vinxa Live Server:', err);
      process.exit(1);
    });
}
