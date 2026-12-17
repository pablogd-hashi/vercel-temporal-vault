import type { NextConfig } from 'next';

const config: NextConfig = {
  // Workspace packages ship TypeScript source.
  transpilePackages: ['@dal/contracts', '@dal/security'],
  // The Temporal client uses native gRPC modules; keep it out of the bundle.
  serverExternalPackages: ['@temporalio/client', '@temporalio/common', '@temporalio/proto', '@grpc/grpc-js', 'pino'],
  poweredByHeader: false,
  // No dev-mode overlay button: the playground is recorded for screenshots and demos.
  devIndicators: false,
  // Do not generate AGENTS.md files in the repository.
  agentRules: false,
  experimental: { agentUpgrade: false },
  async headers() {
    return [{
      source: '/(.*)',
      headers: [
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'same-origin' },
      ],
    }];
  },
};
export default config;
