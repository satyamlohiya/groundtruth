import type { NextConfig } from 'next';

// Static site (out/): the game runs entirely in the browser and talks to Overpass directly,
// so it can be hosted anywhere. PAGES_BASE_PATH sets a sub-path (e.g. GitHub Pages /groundtruth).
const basePath = process.env.PAGES_BASE_PATH || '';

const nextConfig: NextConfig = {
  output: 'export',
  basePath,
  trailingSlash: true,
  env: { NEXT_PUBLIC_BASE_PATH: basePath },
  transpilePackages: ['@groundtruth/ui', '@groundtruth/osm'],
  turbopack: {
    rules: {
      '*.css': {
        loaders: ['@tailwindcss/turbopack'],
        as: '*.css',
      },
    },
  },
};

export default nextConfig;
