import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  allowedDevOrigins: [
    'localhost',
    '127.0.0.1',
    '10.1.22.8',
    'h4gr58gx-3000.use2.devtunnels.ms',
    '*.use2.devtunnels.ms',
    '*.devtunnels.ms',
  ],
  transpilePackages: ['@gastro-qr/shared', 'three'],
  images: {
    unoptimized: true,
  },
  async rewrites() {
    const apiTarget = process.env.API_INTERNAL_URL || 'http://127.0.0.1:4000';
    return [
      {
        source: '/api/:path*',
        destination: `${apiTarget}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;
