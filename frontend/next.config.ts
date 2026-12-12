import type { NextConfig } from "next";
import path from "node:path";

const backendUrl = process.env.MARKETMIND_API_URL || "http://127.0.0.1:3001";

const nextConfig: NextConfig = {
  turbopack: {
    root: path.resolve(__dirname),
  },
  images: {
    unoptimized: true,
  },
  async rewrites() {
    if (process.env.VERCEL) {
      return [
        {
          source: "/favicon.ico",
          destination: "/icon.svg",
        },
      ];
    }
    return [
      {
        source: "/favicon.ico",
        destination: "/icon.svg",
      },
      {
        source: "/api/v1/:path*",
        destination: `${backendUrl}/api/v1/:path*`,
      },
      {
        source: "/api/engine/:path*",
        destination: `${backendUrl}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;
