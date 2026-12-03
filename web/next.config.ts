import type { NextConfig } from 'next';
import dotenv from 'dotenv';
dotenv.config({ path: '../.env' });
dotenv.config();

if (process.env.SKIP_ENV_VALIDATION !== 'true' && !process.env.APP_PASSCODE?.trim()) {
  throw new Error('FATAL: APP_PASSCODE environment variable is not set. Refusing to start Vinxa Web.');
}

const nextConfig: NextConfig = {
  transpilePackages: ['@vinxa/shared'],
};

export default nextConfig;
